pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const PROTO: u32 = 1;

pub mod code;
pub mod fingerprint;
pub mod limits;
pub mod noise;
pub mod proto;
pub mod scan;
