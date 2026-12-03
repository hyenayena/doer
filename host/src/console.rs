//! Lines on the doer's terminal: one per call yena makes, short: `18:03:45 read  Projects/src/a.ts`. Never contents.

use crate::confirm::clean;
use std::time::{SystemTime, UNIX_EPOCH};

/// The local time of day, `HH:MM:SS` (UTC where the platform gives no local time).
pub fn clock() -> String {
	let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
	let s = local_secs_of_day(now).unwrap_or(now % 86_400);
	format!("{:02}:{:02}:{:02}", s / 3600, (s / 60) % 60, s % 60)
}

#[cfg(unix)]
fn local_secs_of_day(now: u64) -> Option<u64> {
	let t = libc::time_t::try_from(now).ok()?;
	// SAFETY: localtime_r writes only into the tm we own.
	let mut tm: libc::tm = unsafe { std::mem::zeroed() };
	if unsafe { libc::localtime_r(&t, &mut tm) }.is_null() {
		return None;
	}
	Some(tm.tm_hour as u64 * 3600 + tm.tm_min as u64 * 60 + tm.tm_sec as u64)
}

#[cfg(not(unix))]
fn local_secs_of_day(_now: u64) -> Option<u64> {
	None
}

pub const BOLD: &str = "1";
pub const DIM: &str = "2";
pub const RED: &str = "31";
pub const GREEN: &str = "32";
pub const YELLOW: &str = "33";
pub const MAGENTA: &str = "35";
pub const CYAN: &str = "36";
/// Yena's gold, the colour of the paw on Yena's own banner.
pub const GOLD: &str = "38;5;220";

/// Yena's paw, small: four toes over the pad, as on Yena's banner.
pub const PAW: [&str; 4] = [
	"  ▄▄ ▄▄",
	"▄▄ ▀▀ ▀▀ ▄▄",
	"▀▀ ▄▄▄▄▄ ▀▀",
	"  ▀▀▀▀▀▀▀",
];

/// The paw in gold with `side` lines beside its middle rows; each line padded so the text lines up.
pub fn with_paw(side: &[String], on: bool) -> String {
	let width = PAW.iter().map(|r| r.chars().count()).max().unwrap_or(0);
	let top = (PAW.len().saturating_sub(side.len())) / 2;
	PAW.iter()
		.enumerate()
		.map(|(i, row)| {
			let paw = paint(&format!("{BOLD};{GOLD}"), row, on);
			match i.checked_sub(top).and_then(|j| side.get(j)) {
				Some(text) => format!("{paw}{}   {text}", " ".repeat(width - row.chars().count())),
				None => paw,
			}
		})
		.collect::<Vec<_>>()
		.join("\n")
}

/// Colour only on a terminal and without NO_COLOR, so a log file stays plain text.
pub fn colors(tty: bool) -> bool {
	tty && std::env::var_os("NO_COLOR").is_none()
}

pub fn err_colors() -> bool {
	use std::io::IsTerminal;
	colors(std::io::stderr().is_terminal())
}

pub fn out_colors() -> bool {
	use std::io::IsTerminal;
	colors(std::io::stdout().is_terminal())
}

/// `codes` like "1;32"; plain text when `on` is false.
pub fn paint(codes: &str, text: &str, on: bool) -> String {
	if on && !text.is_empty() {
		format!("\x1b[{codes}m{text}\x1b[0m")
	} else {
		text.to_string()
	}
}

fn op_color(op: &str) -> &'static str {
	match op {
		"write" => YELLOW,
		"bash" => MAGENTA,
		_ => CYAN,
	}
}

/// `read  Projects/a.ts`, `bash  Projects $ npm test  ✗ denied`, `write Projects/b.md  2.4s`; none for `status`, which yena asks on its own.
pub fn call_line(op: &str, folder: &str, target: &str, outcome: &str, ms: u128, on: bool) -> Option<String> {
	if op == "status" {
		return None;
	}
	let folder = clean(folder, 64);
	let target = clean(target, 120);
	let what = match op {
		"bash" => format!("{} {} {target}", paint(DIM, &folder, on), paint(DIM, "$", on)),
		_ if target.is_empty() => folder,
		_ => format!("{}{target}", paint(DIM, &format!("{folder}/"), on)),
	};
	let took = if ms >= 1000 { format!("  {}", paint(DIM, &format!("{:.1}s", ms as f64 / 1000.0), on)) } else { String::new() };
	let failed = if outcome == "ok" { String::new() } else { format!("  {}", paint(&format!("{BOLD};{RED}"), &format!("✗ {outcome}"), on)) };
	let op_cell = paint(&format!("{BOLD};{}", op_color(op)), &format!("{op:<5}"), on);
	Some(format!("{} {op_cell} {what}{failed}{took}", paint(DIM, &clock(), on)))
}

pub fn say(line: &str) {
	eprintln!("{line}");
}

/// A line about the connection: `● connected`, `○ yena unreachable, retrying`.
pub fn state(up: bool, text: &str) {
	let on = err_colors();
	let mark = if up { paint(GREEN, "●", on) } else { paint(YELLOW, "○", on) };
	say(&format!("{} {mark} {}", paint(DIM, &clock(), on), if up { text.to_string() } else { paint(DIM, text, on) }));
}
