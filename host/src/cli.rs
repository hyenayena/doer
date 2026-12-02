//! The yena-doer command line (hand-parsed): pair, run, allow, disallow, folders, status, unpair, audit.

use crate::audit::{now_secs, Audit};
use crate::code::{encode, normalize_url, Pairing};
use crate::config::{allow, hex, unhex, AllowContext, Pending, Store, SYSTEM_DIRS};
use crate::confirm::TtyPrompter;
use crate::fingerprint::fingerprint;
use crate::limits::CODE_TTL_SECS;
use crate::ops::Ctx;
use crate::platform;
use crate::reconnect::{self, WsDialer, EXIT_ERROR, EXIT_OK};
use crate::sandbox::Sandbox;
use std::path::PathBuf;
use std::sync::Arc;

pub const EXIT_USAGE: i32 = 2;

const USAGE: &str = "Usage: yena-doer <command>
  pair <ws://host|wss://host>   pair with a yena server (prints a code to paste into yena)
  run                           stay connected to the paired yena
  allow <dir> [--name <n>] [--net] [--confirm]
                                let yena work in a folder (--net: bash may use the network;
                                --confirm: ask here before every bash command)
  disallow <name>               take a folder back
  folders                       list the allowed folders
  status                        the pairing, the folders and the bash sandbox
  unpair                        forget the server and make a new doer key
  audit [--tail <n>]            the last entries of the audit log (default 20)
  --version, help";

fn stores() -> Result<(Store, Option<PathBuf>), String> {
	let dir = platform::config_dir().ok_or("no home folder to keep the config in")?;
	Ok((Store::new(dir), platform::state_dir()))
}

pub fn sandbox() -> Sandbox {
	crate::sandbox::detect()
}

fn ctx(store: Store, state: Option<PathBuf>) -> Arc<Ctx> {
	Arc::new(Ctx {
		store: Arc::new(store),
		prompter: Arc::new(TtyPrompter::default()),
		audit: Arc::new(Audit::new(state)),
		sandbox: sandbox(),
	})
}

pub fn main(args: Vec<String>) -> i32 {
	if platform::is_root() {
		eprintln!("yena-doer does not run as root");
		return EXIT_ERROR;
	}
	let words: Vec<&str> = args.iter().map(String::as_str).collect();
	let result = match words.as_slice() {
		["--version"] | ["-V"] => {
			println!("yena-doer {}", crate::VERSION);
			Ok(EXIT_OK)
		}
		["help"] | ["--help"] | ["-h"] => {
			println!("{USAGE}");
			Ok(EXIT_OK)
		}
		["pair", url] => pair(url),
		["run"] => run(),
		["allow", dir, rest @ ..] => allow_cmd(dir, rest),
		["disallow", name] => disallow(name),
		["folders"] => folders(),
		["status"] => status(),
		["unpair"] => unpair(),
		["audit"] => audit(20),
		["audit", "--tail", n] => n.parse().map_err(|_| "--tail needs a number".to_string()).and_then(audit),
		_ => {
			eprintln!("{USAGE}");
			return EXIT_USAGE;
		}
	};
	result.unwrap_or_else(|e| {
		eprintln!("yena-doer: {e}");
		EXIT_ERROR
	})
}

fn pair(url: &str) -> Result<i32, String> {
	let url = normalize_url(url)?;
	let (store, state) = stores()?;
	let key = store.key_or_new()?;
	let mut psk = [0u8; 32];
	let mut id = [0u8; 8];
	getrandom::getrandom(&mut psk).map_err(|e| e.to_string())?;
	getrandom::getrandom(&mut id).map_err(|e| e.to_string())?;
	let expires = (now_secs() as u32).saturating_add(CODE_TTL_SECS);
	let mut c = store.load()?;
	c.pending = Some(Pending {
		id: hex(&id),
		psk: hex(&psk),
		expires,
		url: url.clone(),
	});
	store.save(&c)?;
	let p = Pairing {
		doer_pub: key.public,
		psk,
		id,
		expires,
		host: url.clone(),
	};
	println!("Pairing code (valid for 10 minutes, single use):\n\n{}\n", encode(&p));
	println!("In yena (only you can do this, not an assistant):\n  account add <name> --kind doer\n  account secret <name> code   (paste the code)\n  account grant doer            (once)\n\nWaiting for yena at {url}…");
	let ctx = ctx(store, state);
	let code = reconnect::pair(&mut WsDialer, ctx.clone(), &key, &p);
	if code != EXIT_OK {
		return Ok(code);
	}
	Ok(reconnect::run(&mut WsDialer, ctx, &key, None))
}

fn run() -> Result<i32, String> {
	let (store, state) = stores()?;
	let key = store.key()?.ok_or("this doer has no key yet; pair first: yena-doer pair <url>")?;
	let c = store.load()?;
	let ctx = ctx(store, state);
	let bash = match &ctx.sandbox {
		Sandbox::Unavailable(why) => format!("unavailable: {why}"),
		s => s.name().to_string(),
	};
	let url = c.server.as_ref().map(|s| s.url.clone()).unwrap_or_default();
	eprintln!(
		"yena-doer {} -> {url}; bash: {bash}; folders: {}",
		crate::VERSION,
		c.folders.iter().map(|f| f.name.as_str()).collect::<Vec<_>>().join(", ")
	);
	Ok(reconnect::run(&mut WsDialer, ctx, &key, None))
}

fn allow_cmd(dir: &str, rest: &[&str]) -> Result<i32, String> {
	let (mut name, mut net, mut confirm) = (None, false, false);
	let mut it = rest.iter();
	while let Some(w) = it.next() {
		match *w {
			"--net" => net = true,
			"--confirm" => confirm = true,
			"--name" => name = Some(it.next().ok_or("--name needs a value")?.to_string()),
			other => return Err(format!("unknown option {other}")),
		}
	}
	let (store, state) = stores()?;
	let mut c = store.load()?;
	let home = platform::home();
	let protected: Vec<PathBuf> = [Some(store.dir.clone()), state].into_iter().flatten().collect();
	let ctx = AllowContext {
		home: home.as_deref(),
		protected: &protected,
		system: SYSTEM_DIRS,
	};
	let f = allow(&mut c, std::path::Path::new(dir), name.as_deref(), net, confirm, &ctx)?;
	store.save(&c)?;
	println!(
		"Allowed \"{}\": {}{}{}",
		f.name,
		f.path,
		if f.net { " (network on)" } else { "" },
		if f.confirm { " (confirm each command)" } else { "" }
	);
	Ok(EXIT_OK)
}

fn disallow(name: &str) -> Result<i32, String> {
	let (store, _) = stores()?;
	let mut c = store.load()?;
	let before = c.folders.len();
	c.folders.retain(|f| f.name != name);
	if c.folders.len() == before {
		return Err(format!("no allowed folder named \"{name}\""));
	}
	store.save(&c)?;
	println!("\"{name}\" is no longer allowed");
	Ok(EXIT_OK)
}

fn folders() -> Result<i32, String> {
	let (store, _) = stores()?;
	let c = store.load()?;
	if c.folders.is_empty() {
		println!("No allowed folders. Add one: yena-doer allow <dir>");
	}
	for f in &c.folders {
		println!(
			"{}  {}{}{}",
			f.name,
			f.path,
			if f.net { "  net" } else { "" },
			if f.confirm { "  confirm" } else { "" }
		);
	}
	Ok(EXIT_OK)
}

fn status() -> Result<i32, String> {
	let (store, _) = stores()?;
	let c = store.load()?;
	let key = store.key()?;
	match (&c.server, &key) {
		(Some(s), Some(k)) => {
			let words = unhex::<32>(&s.pin)
				.map(|pin| fingerprint(&pin, &k.public))
				.unwrap_or_else(|| "(damaged pin)".into());
			println!("Paired with {}\nFingerprint: {words}", s.url);
		}
		_ if c.pending.is_some() => println!("Pairing pending (run yena-doer pair again if the code expired)"),
		_ => println!("Not paired"),
	}
	match sandbox() {
		Sandbox::Unavailable(why) => println!("bash: unavailable ({why})"),
		s => println!("bash: {}", s.name()),
	}
	println!(
		"Folders: {}",
		if c.folders.is_empty() {
			"none".to_string()
		} else {
			c.folders.iter().map(|f| f.name.clone()).collect::<Vec<_>>().join(", ")
		}
	);
	Ok(EXIT_OK)
}

fn unpair() -> Result<i32, String> {
	let (store, _) = stores()?;
	let mut c = store.load()?;
	c.server = None;
	c.pending = None;
	store.save(&c)?;
	store.new_key()?;
	println!("Unpaired: the server is forgotten and this doer has a new key. In yena: account remove <name>");
	Ok(EXIT_OK)
}

fn audit(tail: usize) -> Result<i32, String> {
	let (_, state) = stores()?;
	let file = state.ok_or("no state folder")?.join("audit.log");
	let text = std::fs::read_to_string(&file).unwrap_or_default();
	let lines: Vec<&str> = text.lines().collect();
	for l in &lines[lines.len().saturating_sub(tail)..] {
		println!("{l}");
	}
	Ok(EXIT_OK)
}
