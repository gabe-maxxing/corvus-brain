//! A single typed deployment configuration for the checker, relay and council.
use serde::{Deserialize, Serialize};
use std::{env, fs};
use toml::Value;

#[derive(Serialize, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct Config {
    pub ntfy_server: String,
    pub brain_topic: String,
    pub steer_topic: String,
    pub spread_topic: String,
    pub bus_repo: String,
    pub bus_pr: u32,
    pub bus_branch: String,
    pub main_branch: String,
    pub seats: Vec<String>,
    pub default_seat: String,
    pub council_seat: String,
    pub human_seat: String,
    pub quiet_start: u32,
    pub quiet_end: u32,
    pub utc_offset: i64,
    pub lease_seconds: i64,
    pub beat_seconds: i64,
    pub max_line_length: usize,
    pub spread_root: String,
    pub spread_since: i64,
}

impl Config {
    pub fn load() -> Result<Self, String> {
        let path = env::var("BRAIN_CONFIG").unwrap_or_else(|_| "brain.toml".into());
        let raw = fs::read_to_string(&path).map_err(|e| format!("{path}: {e}"))?;
        let mut base: toml::Table =
            toml::from_str(include_str!("../../brain.toml")).map_err(|e| e.to_string())?;
        let values: toml::Table = toml::from_str(&raw).map_err(|e| format!("{path}: {e}"))?;
        base.extend(values);
        for (key, value) in &mut base {
            let name = format!("BRAIN_{}", key.to_ascii_uppercase());
            if let Ok(s) = env::var(&name) {
                if s.is_empty() {
                    continue;
                }
                *value = match value {
                    Value::Integer(_) => Value::Integer(
                        s.parse()
                            .map_err(|_| format!("{name} expects an integer"))?,
                    ),
                    Value::String(_) => Value::String(s),
                    Value::Array(_) => Value::Array(
                        s.split(',')
                            .map(|v| Value::String(v.trim().into()))
                            .collect(),
                    ),
                    _ => return Err(format!("unsupported config key: {key}")),
                };
            }
        }
        let c: Config = Value::Table(base)
            .try_into()
            .map_err(|e| format!("{path}: {e}"))?;
        c.validate()?;
        Ok(c)
    }

    fn validate(&self) -> Result<(), String> {
        let identifier = |s: &str| {
            !s.is_empty()
                && s.len() <= 128
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        };
        if !self
            .seats
            .iter()
            .all(|s| identifier(s) && s == &s.to_ascii_lowercase())
            || [&self.default_seat, &self.human_seat, &self.council_seat]
                .iter()
                .any(|s| !self.seats.contains(s))
        {
            return Err("seats must be lowercase identifiers and include default_seat, council_seat and human_seat".into());
        }
        if self.quiet_start > 23
            || self.quiet_end > 23
            || !(-23..=23).contains(&self.utc_offset)
            || self.beat_seconds <= 0
            || self.beat_seconds >= self.lease_seconds
            || self.max_line_length == 0
        {
            return Err("invalid quiet hours, UTC offset, heartbeat, lease or line length".into());
        }
        if ![&self.brain_topic, &self.steer_topic, &self.spread_topic]
            .iter()
            .all(|s| s.is_empty() || identifier(s))
        {
            return Err(
                "topic names must contain only letters, digits, underscores and hyphens".into(),
            );
        }
        let server = self.ntfy_server.strip_prefix("https://");
        if !server.is_some_and(|s| {
            !s.is_empty()
                && s.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".:-/".contains(&b))
        }) {
            return Err("ntfy_server requires an HTTPS origin or base path".into());
        }
        if !self.bus_repo.is_empty()
            && !(self.bus_repo.split('/').count() == 2
                && self.bus_repo.split('/').all(|v| {
                    !v.is_empty()
                        && v != "."
                        && v != ".."
                        && v.bytes()
                            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                }))
        {
            return Err("bus_repo must be owner/repository".into());
        }
        Ok(())
    }
}
