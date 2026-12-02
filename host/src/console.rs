//! Lines on the doer's terminal: one per call (time, op, folder, path or clipped command, outcome, ms). Never contents.

use crate::confirm::clean;
use std::time::{SystemTime, UNIX_EPOCH};

pub fn clock() -> String {
	let s = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) % 86_400;
	format!("{:02}:{:02}:{:02}Z", s / 3600, (s / 60) % 60, s % 60)
}

pub fn call_line(op: &str, folder: &str, target: &str, outcome: &str, ms: u128) -> String {
	format!(
		"{} {op:<6} {} {} → {outcome} ({ms} ms)",
		clock(),
		clean(folder, 64),
		clean(target, 120)
	)
}

pub fn say(line: &str) {
	eprintln!("{line}");
}
