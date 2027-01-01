import {execFile} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {BinaryInfo, BinaryStore} from './store.js';
import {nativeLinuxTarget} from './targets.js';
import {YENADOER_REPO} from './fetch.js';

/** Where "doer binaries build" looks for the sources by default: a checkout of yenadoer next to yena. */
export const SOURCES_DIR = '/workplace/yenadoer';

/**
 * Builds yenadoer from a checkout of its sources (its own repository) for the container's own Linux target with cargo
 * (in the image since AGENT-12) and stores it.
 */
export async function buildNative(store: BinaryStore, sourceDir: string, signal?: AbortSignal): Promise<BinaryInfo> {
	const target = nativeLinuxTarget();
	if (!target) throw new Error(`No yenadoer target for this machine (${process.arch})`);
	const manifest = path.join(sourceDir, 'Cargo.toml');
	if (!existsSync(manifest) || !/^name\s*=\s*"yenadoer"/m.test(readFileSync(manifest, 'utf8'))) {
		throw new Error(`No yenadoer sources in ${sourceDir}: git clone ${YENADOER_REPO}.git there (the projects folder), or doer binaries fetch`);
	}
	const version = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(manifest, 'utf8'))?.[1] ?? '0.0.0';
	const out = mkdtempSync(path.join(tmpdir(), 'yenadoer-build-'));
	try {
		const run = (args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> =>
			new Promise((resolve, reject) => {
				execFile(args[0] as string, args.slice(1), {env, maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60_000, ...(signal && {signal})}, (err, stdout) => {
					if (!err) return resolve(stdout);
					reject(new Error(err.code === 'ENOENT' ? 'cargo is not installed in this image (./yenapi build + ./yenapi rebuild)' : `${args[0]} failed: ${err.message.split('\n').slice(-3).join(' ')}`));
				});
			});
		const triple = /^host: (\S+)$/m.exec(await run(['rustc', '-vV']))?.[1];
		if (!triple) throw new Error('rustc did not name its host target');
		// Static, so the program runs on any Linux of that architecture. An explicit --target keeps RUSTFLAGS off the
		// proc macros, which cannot be built static on musl.
		await run(['cargo', 'build', '--release', '--locked', '--target', triple, '--manifest-path', manifest], {...process.env, CARGO_TARGET_DIR: out, CARGO_TERM_COLOR: 'never', RUSTFLAGS: '-C target-feature=+crt-static'});
		return store.add(target, readFileSync(path.join(out, triple, 'release', 'yenadoer')), {version, source: 'build'});
	} finally {
		rmSync(out, {recursive: true, force: true});
	}
}
