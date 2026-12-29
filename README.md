# doer

Doers let yena work on your own machines. A doer ([yenadoer](https://github.com/hyenayena/yenadoer), its own repository) runs on a Mac, laptop or Linux box, connects out to yena, and lets yena read and write files and run sandboxed commands in the folders you allowed on that machine. Doers never talk to each other; yena is the hub.

This module is the yena side: the endpoint, the sessions and the `doer` command.

| | |
|---|---|
| Category | `connector` |
| Commands | `doer` |
| Skill | [skills/doer/SKILL.md](skills/doer/SKILL.md), how an assistant uses it |
| Depends on | `core`, `web` |
| Credentials | `doer: write`, `doer-server: write`, in the account module |
| Endpoint | `ws://<host>/doer` on the yenapi host's web server (`host.server`, port 80); Noise-encrypted, not behind the page sign-in |
| Data | `<data>/doers.json`, `<data>/bin` |
| Not exported | `doers.json` |
| Protocol | [protocol/README.md](protocol/README.md), the same files as in yenadoer |
| For other modules | `src/public.ts` |

## Pairing (only you, never an assistant)

1. **On the machine:** `yenadoer pair ws://<yena-host>` (or `wss://…` behind a TLS proxy) prints a `YD1-…` code.
2. **In yena:** `account add <name> --kind doer`, then `account secret <name> code` and paste the code. Once: `account grant doer`.
3. **Compare the six words** both sides show: `Paired. Fingerprint: …` on the machine, `doer status <name>` here. If they differ: `account remove <name>`, `yenadoer unpair`, and pair again.
4. **On the machine:** `yenadoer allow <dir>` (`--net`, `--confirm` as needed). The doer keeps running; later just `yenadoer` (the same as `yenadoer run`).

About the code: it is single use, valid 10 minutes or as long as `--ttl` says (up to 7 days; yena accepts an expiry at most 7 days and a minute ahead, `LIMITS.codeAheadSecs`). Running `pair` again shows the same code until it is used or expires; `--new` makes a fresh one.

## Commands

A target is `doer:folder[/path]`. `help doer` gives every usage.

| Command | Assistant | What it does |
|---|---|---|
| `doer status [doer]` | safe | The server and every doer account (connected, disconnected, pairing, not paired, disabled) with version, platform and folders. With a name also the fingerprint, the pinned host and the bash sandbox |
| `doer read <target> [--from <line>]` | safe | Text, up to 2000 lines; a binary file shows its size |
| `doer write <target> [--create\|--replace] <text…>` | safe | Writes a file |
| `doer bash <target> [--timeout <s>] [--autorun] <command…>` | safe | Runs a command in the folder's sandbox, with every `.yenarules` applied. There is no list command: use `doer bash <doer>:<folder> ls` |
| `doer install [--url <address>]` | safe | Prints one line that installs yenadoer on a machine |
| `doer binaries` | confirm | Lists what yena hands out; `fetch` and `build` add to it, see below |
| `doer rotate-key` | deny | A new server key; every doer pairs again. Also refused for an assistant's run |

The output of `doer bash` is untrusted data from that machine, shown sanitized. A non-zero exit, signal or timeout ends the command with an error after the output.

### When the doer asks you first

| Command | It asks for |
|---|---|
| `write` | `.yenarules` ask paths and autorun files |
| `bash` | Folders allowed with `--net` or `--confirm`; `--autorun`; on Linux, a folder too big to see whole |

The questions (`ask` events) are asked in yena, never on the machine:

- An assistant's run asks you through the host's `CommandContext.confirm`: always a prompt; auto mode and "always" do not apply.
- A line you typed is already your yes.
- A caller that cannot ask answers no.

The ops take an `ask` option for this (`Ask`).

## Installing yenadoer on a machine

`doer install` prints one line for the machine. That line downloads `/doer/install.sh` from yena, checks its SHA-256 against the hash printed in yena's console (trust the console, not the network), and runs it. The installer:

1. picks the build from `uname -s`/`uname -m` (macOS or Linux, arm64 or x86_64);
2. downloads `/doer/bin/<target>` and checks the SHA-256 it carries; a changed download installs nothing;
3. installs `~/.local/bin/yenadoer` (`YENADOER_DIR` to change it) and prints the pairing command.

It refuses root.

### What yena hands out

- `doer binaries fetch [<x.y.z>]` downloads a release of yenadoer from GitHub. The default is the version this module speaks with (`YENADOER_VERSION`). The release's `SHA256SUMS` has to be signed with yena's release key (`src/install/release-key.ts`), and each file is checked against it and its ELF or Mach-O header. An unsigned release is refused.
- `doer binaries build [<dir>]` builds this machine's Linux target with cargo from a checkout of yenadoer (default `/workplace/yenadoer`, i.e. cloned into the projects folder). The build is static (`+crt-static` with an explicit `--target`), so it runs on any Linux of that architecture.
- Files live in `<data>/bin` (0600) with their hashes in `bin.json`; a file changed on disk is not served.

### The download routes

`/doer/install.sh` and `/doer/bin/<target>` are public GET routes (web `public`), since `curl` has no browser sign-in; integrity comes from the hashes.

- **Token:** each needs the token of a `doer install` line (`?t=`, 128 bits, an hour, 5 installers and 5 programs). Without one the routes answer 404, so strangers can neither download nor use up the caps below. The tokens live in memory: a restart of yena ends them.
- **Flood limits** (429 with `Retry-After`): per IP 30 installers and 6 programs in 10 minutes; for everyone 60 programs and 1 GiB per hour. On a Mac, Docker shows every client as one gateway address, so the global caps are the ones that bite.

## For other modules

`src/public.ts` exports `parseTarget`, `doerRead`, `doerWrite`, `doerBash` (with `onEvent`, `signal`), `doerStatus` and `DoerError {code}`. They work in the process that runs the server (the yena app); elsewhere they throw `not-running`.

## Data and settings

- **Port:** the host's web server's (`YENA_WEB_PORT`, default 80), published on `${YENA_WEB_BIND:-0.0.0.0}`: every interface, so doers on other machines reach it. `127.0.0.1` keeps it local.
- **Account store:** yena's server key (`doer-server`, created on first use), and per doer the `code` while pairing, then the `peer` pin (`{v, pub, host, pairedAt}`).
- **`<data>/doers.json`** (0600): metadata only: last seen, version, platform, arch, sandbox, folder names and flags.
- **Logs:** metadata only (doer names, ops, outcomes, pattern ids); a remote address only for a refused or failed handshake.

## Limits and hardening

> Behind a Cloudflare Tunnel set `YENA_WEB_PROXY=cloudflare`. The limits count per client address, and without it every client has the tunnel's address: anyone could block every doer for 15 minutes with five failed handshakes.

| What | Limit |
|---|---|
| Unauthenticated sockets | 32, 2 per IP. An IP where a doer signed in within 30 days gets in even when they are full, so a flood cannot keep known doers out |
| Upgrades | 30 per IP per minute |
| Failed handshakes | 5 per IP in 10 minutes block it for 15 |
| Hello, handshake | 2 s, 10 s |
| Pings | Every 30 s; closed after 90 s of silence |
| Calls | 8 per doer at once |
| Read and write, bash output | 4 MiB each |

| Refused | Answer |
|---|---|
| Plain HTTP | 404 |
| A request with `Origin` | 403 |
| Text frames | 1003 |
| Unmasked or fragmented frames | 1002 |
| Frames over 65 535 bytes | 1009 |

Both sides scan every message for secrets (keys and well-known tokens); a hit stops the call (`blocked`). The scanner is best effort; the boundary is the doer's sandbox and path rules.

## Development

`dev check doer` runs the TypeScript tests. The Rust program is in yenadoer, whose tests generate `protocol/vectors.json`. After a protocol change copy yenadoer's `protocol/` here; the TypeScript tests check the same bytes (Noise transcripts, codes, fingerprints, hellos, scanner cases).
