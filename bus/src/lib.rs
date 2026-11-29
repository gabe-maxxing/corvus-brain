//! brainbus · the Corvus shared-brain bus.
//!
//! Patterns borrowed from systems that already work at scale:
//! - CPU interrupts + priority levels   -> `Op::priority`, `pager`
//! - CAN bus arbitration (lowest id wins, loser backs off, nobody's frame is destroyed)
//!                                      -> `Ledger::apply` for CLAIM
//! - Kubernetes Lease / ROS 2 liveliness -> lease + heartbeat (`BEAT`)
//! - MQTT Last Will and Testament        -> `WILL`, fired on lease expiry
//! - MQTT retained msg / ROS 2 transient_local durability -> `Ledger` keeps last state per task
//! - MQTT QoS 1 (at least once) + dedup  -> `Ledger` drops repeats within a window
//! - Erlang/OTP supervisor max restart intensity -> escalate after N expiries
//! - DMA (payload by reference)          -> `check`: max 280 chars, big data goes behind a link
//! - cache coherence (versions)          -> `TaskState::version`, `Ledger::changed_since`
pub mod config;
pub mod replay;
pub mod sim;

use std::collections::{BTreeMap, HashMap};

pub const MAX_LINE: usize = 280;
pub const DEFAULT_LEASE: i64 = 2 * 3600;
pub const DEDUP_WINDOW: i64 = 15 * 60;
pub const MAX_RESTARTS: u32 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Op { Blocked, Help, Answer, Steer, Done, Review, Claim, Release, Will, Beat, Report, Note, Dump }

impl Op {
    pub fn parse(s: &str) -> Option<Op> {
        Some(match s.to_ascii_uppercase().as_str() {
            "BLOCKED" => Op::Blocked, "HELP" => Op::Help, "ANSWER" => Op::Answer, "STEER" => Op::Steer,
            "DONE" => Op::Done, "REVIEW" => Op::Review, "CLAIM" => Op::Claim, "RELEASE" => Op::Release,
            "WILL" => Op::Will, "BEAT" => Op::Beat, "REPORT" => Op::Report, "NOTE" => Op::Note, "DUMP" => Op::Dump,
            _ => return None,
        })
    }
    /// Interrupt level, CAN style: lower number = higher priority, wins arbitration.
    pub fn priority(self) -> u8 {
        match self {
            Op::Blocked => 0, Op::Help => 1, Op::Answer | Op::Steer => 2, Op::Done => 3, Op::Review => 4,
            Op::Claim | Op::Release | Op::Will => 5, Op::Beat => 6, Op::Report | Op::Note | Op::Dump => 7,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Line { pub op: Op, pub task: String, pub seat: String, pub text: String }

#[derive(Debug, PartialEq)]
pub enum LineError { Empty, UnknownOp(String), BadTask(String), MissingSeat, Multiline, TooLong(usize), Secret(&'static str) }

fn is_task(s: &str) -> bool {
    !s.is_empty() && s.len() <= 24 && s.chars().next().unwrap().is_ascii_alphanumeric()
        && s.chars().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-')
}

/// Parse `OP TASK [SEAT] text`. The seat may be missing (old lines); `ctx_seat` fills it.
pub fn parse(raw: &str, ctx_seat: Option<&str>, seats: &[String]) -> Result<Line, LineError> {
    let raw = raw.trim();
    let mut it = raw.split_whitespace();
    let op_s = it.next().ok_or(LineError::Empty)?;
    let op = Op::parse(op_s).ok_or_else(|| LineError::UnknownOp(op_s.to_string()))?;
    let task = it.next().unwrap_or("").trim_end_matches([':', '·', ',']).to_string();
    if !is_task(&task) { return Err(LineError::BadTask(task)); }
    let rest: Vec<&str> = it.collect();
    let (seat, text) = match rest.first() {
        Some(s) if seats.iter().any(|seat| seat.eq_ignore_ascii_case(s.trim_end_matches([':', ',']))) =>
            (s.to_ascii_lowercase().trim_end_matches([':', ',']).to_string(), rest[1..].join(" ")),
        _ => (ctx_seat.unwrap_or("unknown").to_ascii_lowercase(), rest.join(" ")),
    };
    Ok(Line { op, task, seat, text: text.trim_start_matches(['·', ' ']).to_string() })
}

/// Validate a line before it goes on the wire: ISA, DMA size rule, no obvious secrets.
pub fn check(raw: &str, seats: &[String], max_length: usize) -> Result<Line, LineError> {
    if raw.contains(['\n', '\r']) { return Err(LineError::Multiline); }
    let n = raw.chars().count();
    if n > max_length { return Err(LineError::TooLong(n)); }
    for (needle, what) in [("sk-", "api key"), ("ghp_", "github token"), ("github_pat_", "github token"),
        ("xoxb-", "slack token"), ("AKIA", "aws key"), ("-----BEGIN", "private key")] {
        if raw.split(|c: char| c.is_whitespace() || c == '=' || c == ':').any(|w| w.starts_with(needle) && w.len() >= 16) {
            return Err(LineError::Secret(what));
        }
    }
    let line = parse(raw, None, seats)?;
    if !seats.contains(&line.seat) { return Err(LineError::MissingSeat); }
    Ok(line)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State { Open, Claimed, Done, Blocked, Expired }

#[derive(Clone, Debug)]
pub struct TaskState {
    pub state: State, pub holder: Option<String>, pub version: u64, pub last_beat: i64, pub lease: i64,
    pub will: Option<String>, pub restarts: u32, pub help_pending: bool, pub last_line: String,
}

#[derive(Debug, PartialEq)]
pub enum Outcome {
    Accepted { version: u64 },
    /// CAN-style arbitration loss: the frame is not destroyed, the sender learns who holds the bus.
    Lost { holder: String },
    Duplicate,
    WillFired { task: String, seat: String, text: String },
    Escalate { task: String, restarts: u32 },
}

/// Retained, versioned state per task (MQTT retained / ROS 2 transient_local).
#[derive(Default)]
pub struct Ledger {
    pub tasks: BTreeMap<String, TaskState>,
    seen: HashMap<u64, i64>,
    pub lease: i64,
}

fn fnv(s: &str) -> u64 { s.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3)) }

fn norm(t: &str) -> String {
    t.to_ascii_lowercase().split_whitespace().filter(|w| !w.starts_with('(')).collect::<Vec<_>>().join(" ")
}

impl Ledger {
    pub fn new() -> Self { Ledger { lease: DEFAULT_LEASE, ..Default::default() } }

    fn entry(&mut self, task: &str) -> &mut TaskState {
        let lease = self.lease;
        self.tasks.entry(task.to_string()).or_insert(TaskState {
            state: State::Open, holder: None, version: 0, last_beat: 0, lease, will: None, restarts: 0,
            help_pending: false, last_line: String::new(),
        })
    }

    /// Supervisor tick: expire leases, fire wills, escalate repeated crashes.
    pub fn tick(&mut self, now: i64) -> Vec<Outcome> {
        let mut out = vec![];
        for (task, st) in self.tasks.iter_mut() {
            if st.state == State::Claimed && now > st.last_beat + st.lease {
                let seat = st.holder.take().unwrap_or_default();
                st.state = State::Expired; st.version += 1; st.restarts += 1;
                let text = st.will.take().unwrap_or_else(|| "lease expired without DONE/BLOCKED".into());
                out.push(Outcome::WillFired { task: task.clone(), seat, text });
                if st.restarts >= MAX_RESTARTS { out.push(Outcome::Escalate { task: task.clone(), restarts: st.restarts }); }
            }
        }
        out
    }

    pub fn apply(&mut self, l: &Line, now: i64) -> Vec<Outcome> {
        let mut out = self.tick(now);
        // QoS 1 means a line may arrive twice (ntfy + bus PR). Drop exact repeats in the window.
        // State ops are idempotent per (op, task, seat): the same CLAIM re-sent with other words is one event.
        let body = if matches!(l.op, Op::Claim | Op::Done | Op::Blocked | Op::Release) { String::new() } else { norm(&l.text) };
        let key = fnv(&format!("{:?}|{}|{}|{}", l.op, l.task, l.seat, body));
        // Do not let deduplication consume a short lease. Long leases retain the original window.
        let window = if l.op == Op::Beat { DEDUP_WINDOW.min(self.lease / 3) } else { DEDUP_WINDOW };
        if let Some(t) = self.seen.get(&key) { if now - t <= window { out.push(Outcome::Duplicate); return out; } }
        self.seen.insert(key, now);
        let st = self.entry(&l.task);
        let live_other = st.state == State::Claimed && st.holder.as_deref() != Some(&l.seat);
        let accepted = match l.op {
            Op::Claim => {
                if live_other { out.push(Outcome::Lost { holder: st.holder.clone().unwrap() }); return out; }
                st.state = State::Claimed; st.holder = Some(l.seat.clone()); st.last_beat = now; true
            }
            Op::Beat => {
                if st.holder.as_deref() != Some(&l.seat) {
                    out.push(Outcome::Lost { holder: st.holder.clone().unwrap_or_else(|| "nobody".into()) }); return out;
                }
                st.last_beat = now; false // a heartbeat refreshes the lease but is not a state change
            }
            Op::Will => { st.will = Some(l.text.clone()); false }
            Op::Done => { st.state = State::Done; st.holder = None; st.will = None; true }
            Op::Blocked => { st.state = State::Blocked; st.holder = None; st.will = None; true }
            Op::Release => {
                if live_other { out.push(Outcome::Lost { holder: st.holder.clone().unwrap() }); return out; }
                st.state = State::Open; st.holder = None; st.will = None; true
            }
            Op::Help => { st.help_pending = true; if st.holder.as_deref() == Some(&l.seat) { st.last_beat = now; } true }
            Op::Answer => { st.help_pending = false; true }
            _ => { if st.holder.as_deref() == Some(&l.seat) { st.last_beat = now; } false }
        };
        if accepted { st.version += 1; st.last_line = format!("{:?} {} {}", l.op, l.seat, l.text); }
        out.push(Outcome::Accepted { version: st.version });
        out
    }

    /// Cache coherence: which tasks changed since the versions a seat last saw.
    pub fn changed_since(&self, seen: &HashMap<String, u64>) -> Vec<String> {
        self.tasks.iter().filter(|(k, v)| seen.get(*k).copied().unwrap_or(0) < v.version).map(|(k, _)| k.clone()).collect()
    }
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Page { Now, Digest, Never }

/// Decide whether to page the operator based on local time.
pub fn pager(l: &Line, hour: u32, quiet: (u32, u32)) -> Page {
    let quiet_now = if quiet.0 > quiet.1 { hour >= quiet.0 || hour < quiet.1 } else { hour >= quiet.0 && hour < quiet.1 };
    let urgent = l.text.contains("!urgent");
    match l.op {
        Op::Done | Op::Blocked => if quiet_now && !urgent { Page::Digest } else { Page::Now },
        _ => Page::Never,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn seats() -> Vec<String> { ["builder", "reviewer", "auditor"].map(String::from).to_vec() }
    fn parse(raw: &str, ctx: Option<&str>) -> Result<Line, LineError> { super::parse(raw, ctx, &seats()) }
    fn check(raw: &str) -> Result<Line, LineError> { super::check(raw, &seats(), 280) }
    fn ln(s: &str) -> Line { parse(s, None).unwrap() }

    #[test] fn isa_parses_seat_or_context() {
        let l = ln("DONE T104 builder https://x/pr/1 green");
        assert_eq!((l.op, l.task.as_str(), l.seat.as_str()), (Op::Done, "T104", "builder"));
        let l = parse("DONE T120 https://x stuff", Some("reviewer")).unwrap();
        assert_eq!(l.seat, "reviewer");
        assert_eq!(parse("CLAIM V2-SAMPLE Builder · ideas", None).unwrap().seat, "builder");
        assert!(matches!(parse("hello T104", None), Err(LineError::UnknownOp(_))));
        assert!(matches!(parse("DONE lowercase", None), Err(LineError::BadTask(_))));
    }
    #[test] fn dma_rule_and_secrets() {
        assert!(matches!(check(&format!("REPORT T104 builder {}", "x".repeat(300))), Err(LineError::TooLong(_))));
        assert_eq!(check(&format!("DONE T104 builder key={}{}", "ghp_", "x".repeat(20))), Err(LineError::Secret("github token")));
        assert!(check("DONE T104 builder https://github.com/o/r/pull/9 green").is_ok());
    }
    #[test] fn priorities_follow_can_order() {
        assert!(Op::Blocked.priority() < Op::Help.priority());
        assert!(Op::Help.priority() < Op::Done.priority());
        assert!(Op::Done.priority() < Op::Claim.priority());
        assert!(Op::Claim.priority() < Op::Report.priority());
    }
    #[test] fn claim_arbitration_loser_backs_off() {
        let mut b = Ledger::new();
        assert_eq!(b.apply(&ln("CLAIM T104 builder"), 0), vec![Outcome::Accepted { version: 1 }]);
        assert_eq!(b.apply(&ln("CLAIM T104 reviewer"), 10), vec![Outcome::Lost { holder: "builder".into() }]);
        assert_eq!(b.tasks["T104"].holder.as_deref(), Some("builder"));
    }
    #[test] fn heartbeat_keeps_lease_and_will_fires_on_silence() {
        let mut b = Ledger::new(); b.lease = 100;
        b.apply(&ln("CLAIM T109 builder"), 0);
        b.apply(&ln("WILL T109 builder example branch contains a draft"), 1);
        b.apply(&ln("BEAT T109 builder"), 90);
        assert!(b.tick(150).is_empty(), "beat at 90 keeps the lease alive until 190");
        let out = b.tick(191);
        assert_eq!(out, vec![Outcome::WillFired { task: "T109".into(), seat: "builder".into(),
            text: "example branch contains a draft".into() }]);
        assert_eq!(b.apply(&ln("CLAIM T109 reviewer"), 200).last(), Some(&Outcome::Accepted { version: 3 }));
    }
    #[test] fn repeated_heartbeats_keep_short_leases_alive() {
        let mut b = Ledger::new();
        b.lease = 90;
        b.apply(&ln("CLAIM T101 builder sample"), 0);
        for t in (20..=200).step_by(20) {
            b.apply(&ln("BEAT T101 builder"), t);
            assert_eq!(b.tasks["T101"].state, State::Claimed);
        }
    }
    #[test] fn supervisor_escalates_after_max_restarts() {
        let mut b = Ledger::new(); b.lease = 10;
        let mut esc = 0;
        for i in 0..3 { b.apply(&ln(&format!("CLAIM T109 builder try {i}")), i * (DEDUP_WINDOW + 100)); esc += b.tick(i * (DEDUP_WINDOW + 100) + 50).iter().filter(|o| matches!(o, Outcome::Escalate { .. })).count(); }
        assert_eq!(esc, 1);
    }
    #[test] fn qos1_duplicates_dropped() {
        let mut b = Ledger::new();
        b.apply(&ln("CLAIM T104 builder (ntfy 200)"), 0);
        assert_eq!(b.apply(&ln("CLAIM T104 builder (ntfy 429)"), 60), vec![Outcome::Duplicate]);
        assert_ne!(b.apply(&ln("CLAIM T104 builder"), DEDUP_WINDOW + 61), vec![Outcome::Duplicate]);
    }
    #[test] fn versions_give_cache_coherence() {
        let mut b = Ledger::new();
        b.apply(&ln("CLAIM T101 builder"), 0); b.apply(&ln("CLAIM T102 auditor"), 0);
        let seen: HashMap<String, u64> = b.tasks.iter().map(|(k, v)| (k.clone(), v.version)).collect();
        b.apply(&ln("BEAT T101 builder"), 5);
        assert!(b.changed_since(&seen).is_empty(), "heartbeats do not invalidate caches");
        b.apply(&ln("DONE T102 auditor https://x"), 6);
        assert_eq!(b.changed_since(&seen), vec!["T102".to_string()]);
    }
    #[test] fn pager_batches_quiet_hours() {
        let q = (23, 8);
        assert_eq!(pager(&ln("DONE T104 builder x"), 3, q), Page::Digest);
        assert_eq!(pager(&ln("DONE T104 builder x !urgent"), 3, q), Page::Now);
        assert_eq!(pager(&ln("DONE T104 builder x"), 10, q), Page::Now);
        assert_eq!(pager(&ln("HELP T104 builder x"), 10, q), Page::Never);
    }
}
