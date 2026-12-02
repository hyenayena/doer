mod common;
use common::TempDir;
use serde_json::json;
use yena_doer::audit::{fields, Audit};
use yena_doer::confirm::{clean, is_yes};

#[test]
fn only_y_or_yes_is_yes_and_prompt_text_is_cleaned() {
	for y in ["y", "Y", "yes", " YES \n"] {
		assert!(is_yes(y), "{y:?}");
	}
	for n in ["", "n", "no", "yep", "sure", "y y"] {
		assert!(!is_yes(n), "{n:?}");
	}
	assert_eq!(clean("a\x1b[31mb\nc", 100), "a [31mb c");
	assert_eq!(clean(&"x".repeat(10), 5).chars().count(), 5);
}

#[test]
fn the_audit_log_rotates_and_keeps_three_files() {
	let t = TempDir::new("audit");
	let a = Audit::with_limit(Some(t.path().join("state")), 200);
	for i in 0..40 {
		a.log("call", fields(&[("op", json!("read")), ("n", json!(i))]));
	}
	let dir = t.path().join("state");
	for f in ["audit.log", "audit.log.1", "audit.log.2", "audit.log.3"] {
		assert!(dir.join(f).exists(), "{f}");
	}
	assert!(!dir.join("audit.log.4").exists());
	let line = std::fs::read_to_string(dir.join("audit.log")).unwrap();
	let first: serde_json::Value = serde_json::from_str(line.lines().next().unwrap()).unwrap();
	assert_eq!(first["event"], "call");
	assert!(first["ts"].as_u64().unwrap() > 1_700_000_000);
	#[cfg(unix)]
	{
		use std::os::unix::fs::PermissionsExt;
		assert_eq!(
			std::fs::metadata(dir.join("audit.log")).unwrap().permissions().mode() & 0o777,
			0o600
		);
	}
}
