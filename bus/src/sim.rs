//! Deterministic simulations (seed 1729). Every number they print is SIMULATED, not observed;
//! the paper labels them that way. The scenarios use a fixed workload.
use crate::{parse, Ledger, Outcome};

pub struct Rng(u64);
impl Rng {
    pub fn new(seed: u64) -> Self { Rng(seed.wrapping_mul(0x9E3779B97F4A7C15) | 1) }
    pub fn next(&mut self) -> u64 { let mut x = self.0; x ^= x << 13; x ^= x >> 7; x ^= x << 17; self.0 = x; x }
    pub fn f(&mut self) -> f64 { (self.next() >> 11) as f64 / (1u64 << 53) as f64 }
    pub fn range(&mut self, a: f64, b: f64) -> f64 { a + (b - a) * self.f() }
}

fn pct(v: &mut [f64], p: f64) -> f64 {
    v.sort_by(|a, b| a.partial_cmp(b).unwrap());
    v[((v.len() as f64 - 1.0) * p).round() as usize]
}

/// S1 · wake latency: polling every `period` s vs an interrupt with a measured delay.
/// Returns (mean, p95, wakeups per day) in seconds.
pub fn wake_latency(period: f64, interrupt_delay: Option<f64>, n: usize, rng: &mut Rng) -> (f64, f64, f64) {
    let mut lat: Vec<f64> = (0..n).map(|_| match interrupt_delay {
        Some(d) => d * rng.range(0.5, 1.5),
        None => { let phase = rng.range(0.0, period); period - phase }
    }).collect();
    let mean = lat.iter().sum::<f64>() / n as f64;
    let wake = match interrupt_delay { Some(_) => 0.0, None => 86400.0 / period };
    (mean, pct(&mut lat, 0.95), wake)
}

#[derive(Debug, Default, Clone)]
pub struct WorkStats { pub dup_minutes: f64, pub dup_tasks: usize, pub makespan: f64, pub lost_arbitrations: usize }

/// S2 · duplicate work. `tasks` open at t=0, `seats` start in the first 30 min and pick the
/// first task free in their view. Without arbitration a claim is visible only after `delay`
/// (mirror/poll lag). With arbitration the seat reads the totally ordered bus back after
/// `readback` and backs off if it lost (CAN style).
pub fn duplicate_work(seats: usize, tasks: usize, delay: f64, arbitration: bool, readback: f64, rng: &mut Rng) -> WorkStats {
    let mut claims: Vec<Vec<(f64, usize)>> = vec![vec![]; tasks]; // (time, seat) per task
    let mut free_at: Vec<f64> = (0..seats).map(|_| rng.range(0.0, 1800.0)).collect();
    let mut st = WorkStats::default();
    loop {
        let (s, &t) = match free_at.iter().enumerate().min_by(|a, b| a.1.partial_cmp(b.1).unwrap()) { Some(x) => x, None => break };
        if t > 1e8 { break; }
        let visible = |c: &Vec<(f64, usize)>| c.iter().any(|&(ct, cs)| cs != s && ct + delay <= t);
        // A seat only knows what it can see: its own claims and others' claims older than `delay`.
        let pick = (0..tasks).find(|&k| claims[k].iter().all(|&(_, cs)| cs != s) && !visible(&claims[k]));
        let Some(k) = pick else { free_at[s] = f64::INFINITY; if free_at.iter().all(|x| x.is_infinite()) { break } else { continue } };
        claims[k].push((t, s));
        let work = rng.range(20.0, 90.0) * 60.0;
        if arbitration {
            let first = claims[k].iter().min_by(|a, b| a.partial_cmp(b).unwrap()).unwrap().1;
            if first != s { st.lost_arbitrations += 1; free_at[s] = t + readback; continue; }
        }
        let others_working = claims[k].iter().filter(|&&(_, cs)| cs != s).count();
        if others_working > 0 { st.dup_minutes += work / 60.0; st.dup_tasks += 1; }
        free_at[s] = t + work;
        st.makespan = st.makespan.max(t + work);
    }
    st.makespan /= 60.0;
    st
}

#[derive(Debug, Default, Clone)]
pub struct CrashStats { pub crashes: usize, pub mean_recovery_min: f64, pub false_takeovers: usize }

/// S3 · crashed seats. Old rule: a CLAIM silent for 2 h may be taken over (no heartbeats, so a
/// healthy task longer than 2 h looks dead too). New rule: BEAT every 15 min, lease 45 min
/// (3 × beat, like ROS 2 liveliness), WILL fired by the ledger. Either way a free seat polls
/// every `poll` s to notice.
pub fn crash_recovery(n: usize, p_crash: f64, heartbeat: bool, poll: f64, rng: &mut Rng) -> CrashStats {
    let seats = vec![String::from("builder")];
    let mut st = CrashStats::default();
    let mut rec = vec![];
    for i in 0..n {
        let work = rng.range(20.0, 180.0) * 60.0;
        let crashed = rng.f() < p_crash;
        let crash_at = if crashed { rng.range(0.0, work) } else { f64::INFINITY };
        let mut b = Ledger::new();
        b.lease = if heartbeat { 45 * 60 } else { 2 * 3600 };
        let task = format!("T{}", 100 + i % 900);
        b.apply(&parse(&format!("CLAIM {task} builder"), None, &seats).unwrap(), 0);
        let mut t = 0.0f64;
        if heartbeat {
            loop {
                t += 900.0;
                if t >= crash_at.min(work) { break; }
                b.apply(&parse(&format!("BEAT {task} builder"), None, &seats).unwrap(), t as i64);
            }
        }
        // a second seat polls; it takes over when the ledger says the lease expired
        let phase = rng.range(0.0, poll);
        let mut p = phase;
        let mut taken = None;
        while p < 12.0 * 3600.0 {
            if !crashed && p >= work { break; }
            if b.tick(p as i64).iter().any(|o| matches!(o, Outcome::WillFired { .. })) { taken = Some(p); break; }
            p += poll;
        }
        match (crashed, taken) {
            (true, Some(tk)) if tk < crash_at => { st.crashes += 1; st.false_takeovers += 1; }
            (true, Some(tk)) => { st.crashes += 1; rec.push((tk - crash_at) / 60.0); }
            (true, None) => { st.crashes += 1; rec.push((12.0 * 3600.0 - crash_at) / 60.0); }
            (false, Some(_)) => st.false_takeovers += 1,
            (false, None) => {}
        }
    }
    st.mean_recovery_min = if rec.is_empty() { 0.0 } else { rec.iter().sum::<f64>() / rec.len() as f64 };
    st
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn polling_mean_is_half_period() {
        let (m, _, w) = wake_latency(3600.0, None, 20000, &mut Rng::new(1729));
        assert!((m - 1800.0).abs() < 40.0, "{m}"); assert_eq!(w, 24.0);
    }
    #[test] fn arbitration_removes_duplicate_work() {
        let a = duplicate_work(4, 20, 900.0, false, 60.0, &mut Rng::new(1));
        let b = duplicate_work(4, 20, 900.0, true, 60.0, &mut Rng::new(1));
        assert_eq!(b.dup_tasks, 0);
        assert!(a.dup_tasks > 0, "15 min of claim lag must cause some duplicate work");
    }
    #[test] fn heartbeat_has_no_false_takeovers() {
        let s = crash_recovery(500, 0.15, true, 900.0, &mut Rng::new(2));
        assert_eq!(s.false_takeovers, 0);
        let o = crash_recovery(500, 0.15, false, 900.0, &mut Rng::new(2));
        assert!(o.false_takeovers > 0, "old 2 h rule takes over healthy long tasks");
    }
}
