import {execFile} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {BinaryInfo, BinaryStore} from './store.js';
import {nativeLinuxTarget} from './targets.js';

/** Builds yena-doer for the container's own Linux target with cargo (in the image since AGENT-12) and stores it. */
export async function buildNative(store: BinaryStore, moduleDir: string, signal?: AbortSignal): Promise<BinaryInfo> {
	const target = nativeLinuxTarget();
	if (!target) throw new Error(`No yena-doer target for this machine (${process.arch})`);
	const manifest = path.join(moduleDir, 'host', 'Cargo.toml');
	const version = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(manifest, 'utf8'))?.[1] ?? '0.0.0';
	const out = mkdtempSync(path.join(tmpdir(), 'yena-doer-build-'));
	try {
		const run = (args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> =>
			new Promise((resolve, reject) => {
				execFile(args[0] as string, args.slice(1), {env, maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60_000, ...(signal && {signal})}, (err, stdout) => {
					if (!err) return resolve(stdout);
					reject(new Error(err.code === 'ENOENT' ? 'cargo is not installed in this image (./yena build + ./yena rebuild)' : `${args[0]} failed: ${err.message.split('\n').slice(-3).join(' ')}`));
				});
			});
		const triple = /^host: (\S+)$/m.exec(await run(['rustc', '-vV']))?.[1];
		if (!triple) throw new Error('rustc did not name its host target');
		// Static, so the program runs on any Linux of that architecture. An explicit --target keeps RUSTFLAGS off the
		// proc macros, which cannot be built static on musl.
		await run(['cargo', 'build', '--release', '--locked', '--target', triple, '--manifest-path', manifest], {...process.env, CARGO_TARGET_DIR: out, CARGO_TERM_COLOR: 'never', RUSTFLAGS: '-C target-feature=+crt-static'});
		return store.add(target, readFileSync(path.join(out, triple, 'release', 'yena-doer')), {version, source: 'build'});
	} finally {
		rmSync(out, {recursive: true, force: true});
	}
}
