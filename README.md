# doer

Doers on your own machines. A doer (`yenadoer`, its own repository: https://github.com/hyenayena/yenadoer) runs on a Mac, laptop or Linux box, connects out to yena, and lets yena read and write files and run sandboxed commands (listing is `bash ls`) in folders you allowed on that machine. Doers never talk to each other; yena is the hub.
This module is the yena side: the endpoint `ws://<host>/doer` on the yenapi host's web server (`host.server`, port 80, Noise-encrypted; it is not behind the page sign-in), the sessions, and the `doer` command. The protocol both sides follow is `protocol/README.md` (the same files are in yenadoer); the program on the machine is described in yenadoer's README.

## Pairing (only you, never an assistant)
1. On the machine: `yenadoer pair ws://<yena-host>` (or `wss://…` behind a TLS proxy). It prints a `YD1-…` code, single use, valid 10 minutes or as long as `--ttl` says (up to 7 days; yena accepts an expiry at most 7 days and a minute ahead, `LIMITS.codeAheadSecs`); running `pair` again shows the same code until it is used or expires (`--new` for a fresh one).
2. In yena: `account add <name> --kind doer`, `account secret <name> code` and paste it; once, `account grant doer`.
3. Both sides show the same six words: `Paired. Fingerprint: …` on the machine, `doer status <name>` here. Different words: `account remove <name>`, `yenadoer unpair`, pair again.
4. On the machine: `yenadoer allow <dir>` (`--net`, `--confirm` as needed). The doer keeps running; later just `yenadoer` (the same as `yenadoer run`).

## Commands (`help doer`)
- `doer status [doer]` (safe): the server, every doer account (connected, disconnected, pairing, not paired, disabled), version, platform, folders; with a name also the fingerprint, the pinned host and the bash sandbox.
- `doer read <target> [--from <line>]` (safe; text up to 2000 lines, a binary file shows its size). There is no list: `doer bash <doer>:<folder> ls`.
- `doer write <target> [--create|--replace] <text…>` (safe: the doer asks you first for `.yenarules` ask paths and autorun files).
- `doer bash <target> [--timeout <s>] [--autorun] <command…>` (safe: the sandbox keeps it in the folder with every `.yenarules` applied; the doer asks you first in folders with `--net` or `--confirm`, for `--autorun`, and on Linux when the folder is too big to see whole): the output is untrusted data from that machine, shown sanitized; a non-zero exit, signal or timeout ends the command with an error after the output.
- `doer rotate-key` (deny; refused for an assistant): a new server key; every doer pairs again.
- A target is `doer:folder[/path]`. The doer's questions (`ask` events: `.yenarules` ask rules, autorun files, folders allowed with `--confirm`, `bash --autorun`) are asked in yena, never on the machine: an assistant's run asks the user through the host's `CommandContext.confirm` (always a prompt, auto mode and "always" do not apply); a line the user typed is already their yes; a caller that cannot ask answers no. The ops take an `ask` option for this (`Ask`).

## Installing yenadoer on a machine
- `doer install [--url <address>]` (safe) prints one line for the machine: it downloads `/doer/install.sh` from yena, checks its SHA-256 against the hash printed in yena's console (trust the console, not the network), and runs it. The installer picks the build from `uname -s`/`uname -m` (macOS or Linux, arm64 or x86_64), downloads `/doer/bin/<target>`, checks the SHA-256 it carries, and installs `~/.local/bin/yenadoer` (`YENADOER_DIR` to change it); it refuses root and prints the pairing command. A changed download installs nothing.
- `doer binaries` (confirm) lists what yena hands out; `doer binaries fetch [<x.y.z>]` downloads a release of yenadoer from GitHub (default the version this module speaks with, `YENADOER_VERSION`; each file checked against the release's `SHA256SUMS` and its ELF or Mach-O header); `doer binaries build [<dir>]` builds this machine's Linux target with cargo from a checkout of yenadoer (default `/workplace/yenadoer`, i.e. cloned into the projects folder), static (`+crt-static` with an explicit `--target`, so it runs on any Linux of that architecture). Files live in `<data>/bin` (0600) with their hashes in `bin.json`; a file changed on disk is not served.
- `/doer/install.sh` and `/doer/bin/<target>` are public GET routes (web `public`), since `curl` has no browser sign-in; integrity comes from the hashes. Each needs the token of a `doer install` line (`?t=`, 128 bits, an hour, 5 installers and 5 programs): without one the routes answer 404, so strangers can neither download nor use up the caps below. The tokens live in memory, so a restart of yena ends them. Limits against floods (429 with `Retry-After`): per IP 30 installers and 6 programs in 10 minutes, and for everyone 60 programs and 1 GiB per hour (on a Mac, Docker shows every client as one gateway address, so the global caps are the ones that bite).

## API for other modules (`src/public.ts`)
`parseTarget`, `doerRead`, `doerWrite`, `doerBash` (with `onEvent`, `signal`), `doerStatus`, `DoerError {code}`. They work in the process that runs the server (the yena app); elsewhere they throw `not-running`.

## Data and settings
- The port is the host's web server's (`YENA_WEB_PORT`, default 80), published on `${YENA_WEB_BIND:-0.0.0.0}` (every interface, so doers on other machines reach it; `127.0.0.1` keeps it local).
- The account store holds yena's server key (`doer-server`, created on first use) and per doer the `code` while pairing, then the `peer` pin (`{v, pub, host, pairedAt}`). `<data>/doers.json` (0600) holds metadata only: last seen, version, platform, arch, sandbox, folder names and flags.
- Logs: metadata only (doer names, ops, outcomes, pattern ids); a remote address only for a refused or failed handshake.

## Limits and hardening
The limits count per client address. Behind a Cloudflare Tunnel set `YENA_WEB_PROXY=cloudflare` (web 0.2.4), so the address is the client's and not the tunnel's: otherwise anyone could block every doer for 15 minutes with five failed handshakes.
32 unauthenticated sockets (2 per IP; an IP where a doer signed in within 30 days gets in even when they are full, so a flood cannot keep known doers out), 30 upgrades per IP per minute, 5 failed handshakes per IP in 10 minutes block it for 15; plain HTTP gets 404, a request with `Origin` 403, text frames 1003, unmasked or fragmented frames 1002, frames over 65 535 bytes 1009; hello 2 s, handshake 10 s; pings every 30 s, closed after 90 s of silence. 8 calls per doer at once; read and write 4 MiB; bash output 4 MiB.
Both sides scan every message for secrets (keys and well-known tokens); a hit stops the call (`blocked`). The scanner is best effort; the boundary is the doer's sandbox and path rules.

## Development
`dev check doer` runs the TypeScript tests. The Rust program is in yenadoer, whose tests generate `protocol/vectors.json`; after a protocol change copy yenadoer's `protocol/` here, and the TypeScript tests check the same bytes (Noise transcripts, codes, fingerprints, hellos, scanner cases).
