//! Per-OS places of the doer's config and state (protocol/README.md has nothing here; host/README.md does).

use std::path::PathBuf;

pub const APP: &str = "yena-doer";

pub fn home() -> Option<PathBuf> {
	let var = if cfg!(windows) { "USERPROFILE" } else { "HOME" };
	std::env::var_os(var).filter(|v| !v.is_empty()).map(PathBuf::from)
}

fn env_dir(var: &str) -> Option<PathBuf> {
	std::env::var_os(var)
		.filter(|v| !v.is_empty())
		.map(PathBuf::from)
		.filter(|p| p.is_absolute())
}

pub fn config_dir() -> Option<PathBuf> {
	if cfg!(target_os = "macos") {
		home().map(|h| h.join("Library/Application Support").join(APP))
	} else if cfg!(windows) {
		env_dir("APPDATA").map(|d| d.join(APP))
	} else {
		env_dir("XDG_CONFIG_HOME")
			.or_else(|| home().map(|h| h.join(".config")))
			.map(|d| d.join(APP))
	}
}

pub fn state_dir() -> Option<PathBuf> {
	if cfg!(target_os = "macos") {
		home().map(|h| h.join("Library/Logs").join(APP))
	} else if cfg!(windows) {
		env_dir("LOCALAPPDATA").map(|d| d.join(APP))
	} else {
		env_dir("XDG_STATE_HOME")
			.or_else(|| home().map(|h| h.join(".local/state")))
			.map(|d| d.join(APP))
	}
}

#[cfg(unix)]
pub fn is_root() -> bool {
	// SAFETY: geteuid has no preconditions and cannot fail.
	unsafe { libc::geteuid() == 0 }
}

#[cfg(not(unix))]
pub fn is_root() -> bool {
	false
}

#[cfg(unix)]
pub fn uid() -> u32 {
	// SAFETY: as above.
	unsafe { libc::geteuid() }
}

#[cfg(not(unix))]
pub fn uid() -> u32 {
	0
}
