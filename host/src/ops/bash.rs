//! bash: one command in an allowed folder, inside the OS sandbox, with a time limit, an output cap and the autorun guard.

use super::{args, err, folder, Call, Ctx, OpResult};
use crate::confirm::{clean, Answer};
use crate::guard::autorun::Snapshot;
use crate::limits::{AUTORUN_CHANGED_MAX, BASH_AT_ONCE, COMMAND_MAX, EVENT_MAX, OUTPUT_MAX, TIMEOUT_DEFAULT, TIMEOUT_MAX};
use crate::proto::{ErrorCode, FromDoer};
use crate::sandbox::secrets::{HOME_SECRET_DIRS, SYSTEM_SECRET_DIRS};
use crate::sandbox::CommandSpec;
use serde::Deserialize;
use serde_json::json;
use std::io::Read;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::time::{Duration, Instant};

static RUNNING: AtomicUsize = AtomicUsize::new(0);

struct Slot;

impl Drop for Slot {
	fn drop(&mut self) {
		RUNNING.fetch_sub(1, Ordering::SeqCst);
	}
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BashArgs {
	folder: String,
	command: String,
	timeout: Option<u64>,
	autorun: Option<bool>,
}

fn ask(ctx: &Ctx, call: &Call, text: &str) -> Result<(), (ErrorCode, String)> {
	call.waiting();
	match ctx.prompter.ask(text) {
		Answer::Yes => Ok(()),
		Answer::Busy => err(ErrorCode::Busy, "too many questions are waiting on the machine"),
		Answer::Timeout => err(ErrorCode::Refused, "no answer on the machine in time"),
		Answer::NoTerminal => err(ErrorCode::Refused, "the doer has no terminal to ask in"),
		Answer::No => err(ErrorCode::Refused, "the person at the machine said no"),
	}
}

fn private_tmp() -> PathBuf {
	let base = std::fs::canonicalize(std::env::temp_dir()).unwrap_or_else(|_| std::env::temp_dir());
	base.join(format!("yena-doer-{}", crate::platform::uid()))
}

/// Takes the next text chunk of at most 8 KiB from `buf`, cut on a UTF-8 boundary; a trailing partial character waits
/// for more bytes unless `flush` (then invalid bytes become U+FFFD).
fn take_chunk(buf: &mut Vec<u8>, flush: bool) -> Option<String> {
	if buf.is_empty() {
		return None;
	}
	let mut end = buf.len().min(EVENT_MAX);
	if let Err(e) = std::str::from_utf8(&buf[..end]) {
		if e.error_len().is_none() {
			if e.valid_up_to() == 0 && !flush && buf.len() < 4 {
				return None;
			}
			if e.valid_up_to() > 0 {
				end = e.valid_up_to();
			}
		}
	}
	let rest = buf.split_off(end);
	let text = String::from_utf8_lossy(buf).into_owned();
	*buf = rest;
	Some(text)
}

#[cfg(unix)]
fn kill_group(pid: u32, sig: i32) {
	// SAFETY: signals the process group we created for this command.
	unsafe {
		libc::killpg(pid as i32, sig);
	}
}

#[cfg(not(unix))]
fn kill_group(_pid: u32, _sig: i32) {}

pub fn bash(ctx: &Ctx, call: &Call) -> OpResult {
	let a: BashArgs = args(&call.args)?;
	if a.command.is_empty() || a.command.len() > COMMAND_MAX || a.command.contains('\0') {
		return err(ErrorCode::Invalid, "the command is empty, longer than 64 KiB or holds NUL");
	}
	let timeout = a.timeout.unwrap_or(TIMEOUT_DEFAULT);
	if !(1..=TIMEOUT_MAX).contains(&timeout) {
		return err(ErrorCode::Invalid, "timeout is 1 to 1800 seconds");
	}
	let f = folder(ctx, &a.folder)?;
	let root = std::fs::canonicalize(&f.path).map_err(|_| (ErrorCode::NotFound, "the allowed folder is gone".to_string()))?;
	if let crate::sandbox::Sandbox::Unavailable(why) = &ctx.sandbox {
		return err(ErrorCode::Unavailable, why);
	}
	if RUNNING.fetch_add(1, Ordering::SeqCst) >= BASH_AT_ONCE {
		RUNNING.fetch_sub(1, Ordering::SeqCst);
		return err(ErrorCode::Busy, "4 commands already run on this doer");
	}
	let _slot = Slot;
	let autorun = a.autorun == Some(true);
	if f.confirm || autorun {
		let extra = if autorun { " and may change autorun files" } else { "" };
		ask(
			ctx,
			call,
			&format!("yena wants to run in {}{extra}: {}", clean(&f.name, 64), clean(&a.command, 300)),
		)?;
	}
	let base = private_tmp();
	crate::fsutil::private_dir(&base).map_err(|e| (ErrorCode::Failed, e.to_string()))?;
	let run_id = crate::fsutil::random_hex(6);
	let tmp = base.join(format!("cmd-{run_id}"));
	crate::fsutil::private_dir(&tmp).map_err(|e| (ErrorCode::Failed, e.to_string()))?;
	let snap = Snapshot::take(&root, &base.join(format!("snap-{run_id}")));
	let home = crate::platform::home().unwrap_or_else(|| PathBuf::from("/nonexistent"));
	let mut secret_dirs: Vec<PathBuf> = HOME_SECRET_DIRS.iter().map(|s| home.join(s)).filter(|p| p.exists()).collect();
	secret_dirs.extend(SYSTEM_SECRET_DIRS.iter().map(PathBuf::from).filter(|p| p.exists()));
	secret_dirs.extend(
		[crate::platform::config_dir(), crate::platform::state_dir()]
			.into_iter()
			.flatten()
			.filter(|p| p.exists()),
	);
	let mut write_denies = snap.write_denies.clone();
	if !autorun {
		write_denies.extend(snap.autorun_paths.iter().cloned());
	}
	let spec = CommandSpec {
		folder: root.clone(),
		tmp: tmp.clone(),
		home,
		net: f.net,
		autorun_writable: autorun,
		secret_dirs,
		rule_masks: snap.masks.clone(),
		write_denies,
		command: a.command.clone(),
	};
	let result = run_in(ctx, call, &spec, timeout);
	let _ = std::fs::remove_dir_all(&tmp);
	let mut out = result?;
	let changed = snap.compare();
	if !changed.is_empty() {
		let reverted = if autorun { false } else { snap.revert(&changed) };
		let shown: Vec<_> = changed.iter().take(AUTORUN_CHANGED_MAX).collect();
		out["autorun"] = json!({"changed": shown, "reverted": reverted});
	}
	Ok(out)
}

fn run_in(ctx: &Ctx, call: &Call, spec: &CommandSpec, timeout: u64) -> OpResult {
	let mut cmd = ctx.sandbox.command(spec).map_err(|e| (ErrorCode::Unavailable, e))?;
	cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
	#[cfg(unix)]
	{
		use std::os::unix::process::CommandExt;
		cmd.process_group(0);
	}
	let started = Instant::now();
	let mut child = cmd
		.spawn()
		.map_err(|e| (ErrorCode::Failed, format!("could not start the command: {e}")))?;
	let pid = child.id();
	let (tx, rx) = mpsc::channel::<(&'static str, Option<Vec<u8>>)>();
	let mut readers = vec![];
	for (name, pipe) in [
		("stdout", child.stdout.take().map(|p| Box::new(p) as Box<dyn Read + Send>)),
		("stderr", child.stderr.take().map(|p| Box::new(p) as Box<dyn Read + Send>)),
	] {
		let Some(mut pipe) = pipe else { continue };
		let tx = tx.clone();
		readers.push(std::thread::spawn(move || {
			let mut buf = [0u8; 8192];
			loop {
				match pipe.read(&mut buf) {
					Ok(0) | Err(_) => break,
					Ok(n) => {
						if tx.send((name, Some(buf[..n].to_vec()))).is_err() {
							break;
						}
					}
				}
			}
			let _ = tx.send((name, None));
		}));
	}
	drop(tx);
	let (mut bytes, mut truncated, mut timed_out, mut killed_at) = (0u64, false, false, None::<Instant>);
	let mut pending: std::collections::HashMap<&str, Vec<u8>> = Default::default();
	let mut open = readers.len();
	let deadline = started + Duration::from_secs(timeout);
	let emit = |stream: &str, text: String, truncated: &mut bool| {
		let ev = FromDoer::Event {
			id: call.id.clone(),
			kind: "output".into(),
			stream: Some(stream.into()),
			data: Some(text),
			reason: None,
		};
		if call.out.0.try_send(ev).is_err() {
			*truncated = true;
		}
	};
	loop {
		if killed_at.is_none() && (call.cancelled() || Instant::now() >= deadline) {
			timed_out = !call.cancelled();
			kill_group(pid, 15);
			killed_at = Some(Instant::now());
		}
		if killed_at.is_some_and(|t| t.elapsed() >= Duration::from_secs(3)) {
			kill_group(pid, 9);
			let _ = child.kill();
		}
		match rx.recv_timeout(Duration::from_millis(50)) {
			Ok((stream, Some(chunk))) => {
				let room = OUTPUT_MAX.saturating_sub(bytes);
				if room == 0 {
					truncated = true;
					continue;
				}
				let take = (chunk.len() as u64).min(room) as usize;
				truncated |= take < chunk.len();
				bytes += take as u64;
				let buf = pending.entry(stream).or_default();
				buf.extend_from_slice(&chunk[..take]);
				while let Some(t) = take_chunk(buf, false) {
					emit(stream, t, &mut truncated);
				}
			}
			Ok((stream, None)) => {
				if let Some(buf) = pending.get_mut(stream) {
					while let Some(t) = take_chunk(buf, true) {
						emit(stream, t, &mut truncated);
					}
				}
				open -= 1;
			}
			Err(mpsc::RecvTimeoutError::Timeout) => {}
			Err(mpsc::RecvTimeoutError::Disconnected) => open = 0,
		}
		if open == 0 {
			break;
		}
	}
	let status = child.wait().map_err(|e| (ErrorCode::Failed, e.to_string()))?;
	kill_group(pid, 9);
	for r in readers {
		let _ = r.join();
	}
	if call.cancelled() {
		return err(ErrorCode::Cancelled, "cancelled");
	}
	#[cfg(unix)]
	let signal = {
		use std::os::unix::process::ExitStatusExt;
		status.signal().map(|s| match s {
			9 => "SIGKILL".to_string(),
			15 => "SIGTERM".to_string(),
			n => format!("signal {n}"),
		})
	};
	#[cfg(not(unix))]
	let signal: Option<String> = None;
	Ok(
		json!({"exit": status.code(), "signal": signal, "timedOut": timed_out, "ms": started.elapsed().as_millis() as u64, "bytes": bytes, "truncated": truncated}),
	)
}
