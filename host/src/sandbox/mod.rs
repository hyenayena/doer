pub mod secrets;

/// How bash runs on this machine; decided once at start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Sandbox {
	Seatbelt,
	Bwrap,
	Unavailable(String),
}

impl Sandbox {
	pub fn name(&self) -> &'static str {
		match self {
			Sandbox::Seatbelt => "seatbelt",
			Sandbox::Bwrap => "bwrap",
			Sandbox::Unavailable(_) => "unavailable",
		}
	}
}

/// Picks the sandbox for bash on this machine (bash itself arrives with the sandbox code).
pub fn detect() -> Sandbox {
	Sandbox::Unavailable("bash is not built into this doer yet".into())
}
