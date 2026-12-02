//! Prompts for the person at the machine: one at a time, at most 8 waiting, 120 s each; only "y" or "yes" is yes.

use crate::limits::{PROMPT_QUEUE, PROMPT_SECS};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Answer {
	Yes,
	No,
	Timeout,
	NoTerminal,
	Busy,
}

impl Answer {
	pub fn audit(self) -> &'static str {
		match self {
			Answer::Yes => "yes",
			Answer::Timeout => "timeout",
			_ => "no",
		}
	}
}

pub trait Prompter: Send + Sync {
	fn ask(&self, text: &str) -> Answer;
}

pub fn clean(text: &str, max: usize) -> String {
	let mut out: String = text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
	if out.chars().count() > max {
		out = out.chars().take(max.saturating_sub(1)).collect::<String>() + "…";
	}
	out
}

pub fn is_yes(line: &str) -> bool {
	matches!(line.trim().to_ascii_lowercase().as_str(), "y" | "yes")
}

pub struct TtyPrompter {
	one: Mutex<()>,
	waiting: AtomicUsize,
	timeout: Duration,
}

impl Default for TtyPrompter {
	fn default() -> Self {
		TtyPrompter {
			one: Mutex::new(()),
			waiting: AtomicUsize::new(0),
			timeout: Duration::from_secs(PROMPT_SECS),
		}
	}
}

impl Prompter for TtyPrompter {
	fn ask(&self, text: &str) -> Answer {
		if self.waiting.fetch_add(1, Ordering::SeqCst) >= PROMPT_QUEUE {
			self.waiting.fetch_sub(1, Ordering::SeqCst);
			return Answer::Busy;
		}
		let answer = {
			let _guard = self.one.lock().unwrap_or_else(|e| e.into_inner());
			tty_ask(&clean(text, 600), self.timeout)
		};
		self.waiting.fetch_sub(1, Ordering::SeqCst);
		answer
	}
}

#[cfg(unix)]
fn tty_ask(text: &str, timeout: Duration) -> Answer {
	use std::io::{Read, Write};
	use std::os::fd::AsRawFd;
	let Ok(mut tty) = std::fs::OpenOptions::new().read(true).write(true).open("/dev/tty") else {
		return Answer::NoTerminal;
	};
	if write!(tty, "\n{text} [y/N] ").and_then(|_| tty.flush()).is_err() {
		return Answer::NoTerminal;
	}
	let deadline = std::time::Instant::now() + timeout;
	let mut line = Vec::new();
	loop {
		let left = deadline.saturating_duration_since(std::time::Instant::now());
		if left.is_zero() {
			let _ = writeln!(tty, "(no answer: refused)");
			return Answer::Timeout;
		}
		let mut fds = libc::pollfd {
			fd: tty.as_raw_fd(),
			events: libc::POLLIN,
			revents: 0,
		};
		// SAFETY: one valid pollfd, a bounded timeout.
		let n = unsafe { libc::poll(&mut fds, 1, left.as_millis().min(1000) as i32) };
		if n < 0 {
			return Answer::NoTerminal;
		}
		if n == 0 {
			continue;
		}
		let mut b = [0u8; 1];
		match tty.read(&mut b) {
			Ok(0) | Err(_) => return Answer::NoTerminal,
			Ok(_) if b[0] == b'\n' => break,
			Ok(_) => line.push(b[0]),
		}
		if line.len() > 64 {
			break;
		}
	}
	if is_yes(&String::from_utf8_lossy(&line)) {
		Answer::Yes
	} else {
		Answer::No
	}
}

#[cfg(not(unix))]
fn tty_ask(_text: &str, _timeout: Duration) -> Answer {
	Answer::NoTerminal
}

/// A prompter with fixed answers, for tests and for runs that must never prompt.
pub struct Fixed(pub Answer);

impl Prompter for Fixed {
	fn ask(&self, _text: &str) -> Answer {
		self.0
	}
}
