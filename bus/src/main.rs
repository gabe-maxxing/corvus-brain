//! brainbus CLI
//!   brainbus check "<line>"           validate a line before posting (exit 1 = do not send)
//!   brainbus replay <files...>        replay real brain logs, print measured report
//!   brainbus sim                      run the simulations (seed 1729), print CSV
use brainbus::{config::Config, check, replay, sim, LineError};
use std::{env, fs, process::exit};

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let config = Config::load().unwrap_or_else(|e| { eprintln!("configuration: {e}"); exit(2) });
    match args.first().map(String::as_str) {
        Some("config") => println!("{}", serde_json::to_string(&config).unwrap()),
        Some("check") => {
            let line = args[1..].join(" ");
            match check(&line, &config.seats, config.max_line_length) {
                Ok(l) => println!("ok {:?} {} {} p{}", l.op, l.task, l.seat, l.op.priority()),
                Err(LineError::TooLong(n)) => { eprintln!("too long: {n} > {} chars. Put the details in a file or PR and post the link.", config.max_line_length); exit(1) }
                Err(LineError::Secret(w)) => { eprintln!("refused: looks like a {w}. Never post secrets."); exit(1) }
                Err(e) => { eprintln!("bad line: {e:?}. Format: OP Txx seat text (OP = CLAIM|BEAT|DONE|BLOCKED|HELP|ANSWER|WILL|RELEASE|REPORT|STEER)"); exit(1) }
            }
        }
        Some("replay") => {
            let mut ev = vec![];
            for p in &args[1..] {
                let src = fs::read_to_string(p).unwrap_or_else(|e| { eprintln!("{p}: {e}"); exit(1) });
                let name = p.rsplit('/').next().unwrap_or(p);
                let date = name.get(0..10).unwrap_or("1970-01-01");
                if p.split('/').any(|part| part == "inbox") || p.ends_with("bus/inbox.md") {
                    ev.extend(replay::parse_inbox(date, &src, if p.contains("bus/") { "bus" } else { "inbox" }, &config.seats));
                } else if date.chars().nth(4) == Some('-') {
                    ev.extend(replay::parse_mirror(date, &src, &config.seats));
                }
            }
            let r = replay::analyse(ev, &config);
            println!("metric,value");
            for (k, v) in [("events", r.events as f64), ("seats", r.seats as f64), ("tasks", r.tasks as f64),
                ("chars_mean", r.chars_mean), ("chars_p50", r.chars_p50 as f64), ("chars_max", r.chars_max as f64),
                (&*format!("over_{}", config.max_line_length), r.over_limit as f64), ("bytes_now", r.bytes_now as f64), ("bytes_dma", r.bytes_dma as f64),
                ("duplicates_qos1", r.duplicates as f64), ("arbitration_losses", r.arbitration_losses as f64),
                ("pages_naive", r.pages_naive as f64), ("pages_policy_now", r.pages_policy_now as f64),
                ("digests", r.digests as f64), (&*format!("lines_needing_{}", config.human_seat), r.human_lines as f64)] {
                println!("{k},{v:.1}");
            }
            for (op, n) in r.by_op { println!("op_{op},{n}"); }
        }
        Some("sim") => {
            let mut rng = sim::Rng::new(1729);
            let measured: f64 = args.get(1).and_then(|s| s.parse().ok()).unwrap_or(60.0);
            println!("experiment,setting,metric,value");
            for (name, p) in [("poll_60min", 3600.0), ("poll_15min", 900.0), ("poll_5min", 300.0)] {
                let (m, p95, w) = sim::wake_latency(p, None, 20000, &mut rng);
                println!("S1_wake,{name},mean_s,{m:.0}\nS1_wake,{name},p95_s,{p95:.0}\nS1_wake,{name},wakeups_per_day,{w:.0}");
            }
            let (m, p95, w) = sim::wake_latency(0.0, Some(measured), 20000, &mut rng);
            println!("S1_wake,interrupt,mean_s,{m:.0}\nS1_wake,interrupt,p95_s,{p95:.0}\nS1_wake,interrupt,wakeups_per_day,{w:.0}");
            for seats in [2, 4, 6] {
                for arb in [false, true] {
                    let (mut dm, mut dt, mut ms, mut lo) = (0.0, 0.0, 0.0, 0.0);
                    let runs = 500;
                    for _ in 0..runs {
                        let s = sim::duplicate_work(seats, 20, 900.0, arb, 60.0, &mut rng);
                        dm += s.dup_minutes; dt += s.dup_tasks as f64; ms += s.makespan; lo += s.lost_arbitrations as f64;
                    }
                    let tag = if arb { "arbitration" } else { "no_lock" };
                    let r = runs as f64;
                    println!("S2_dupwork,{seats}seats_{tag},dup_tasks_per_night,{:.2}\nS2_dupwork,{seats}seats_{tag},dup_minutes_per_night,{:.1}\nS2_dupwork,{seats}seats_{tag},makespan_min,{:.1}\nS2_dupwork,{seats}seats_{tag},lost_arbitrations,{:.2}", dt / r, dm / r, ms / r, lo / r);
                }
            }
            for hb in [false, true] {
                let s = sim::crash_recovery(5000, 0.15, hb, 900.0, &mut rng);
                let tag = if hb { "beat15_lease45" } else { "silent2h_rule" };
                println!("S3_crash,{tag},crashes,{}\nS3_crash,{tag},mean_recovery_min,{:.1}\nS3_crash,{tag},false_takeovers,{}", s.crashes, s.mean_recovery_min, s.false_takeovers);
            }
        }
        _ => { eprintln!("usage: brainbus check <line> | replay <files...> | sim [interrupt_delay_s]"); exit(2) }
    }
}
