import {createHash, randomBytes} from 'node:crypto';
import {lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {checkBinary, isTarget, type Target} from './targets.js';

export const BINARY_MAX = 64 * 1024 * 1024;

export type BinaryInfo = {target: Target; sha256: string; size: number; version: string; source: 'release' | 'build'; addedAt: string};

/** `<data>/bin`: yena-doer programs yena hands out, with their hashes in bin.json (0600 files in a 0700 folder). */
export class BinaryStore {
	readonly #dir: string;

	constructor(dataDir: string) {
		this.#dir = path.join(dataDir, 'bin');
	}

	list(): BinaryInfo[] {
		try {
			const st = lstatSync(path.join(this.#dir, 'bin.json'));
			if (!st.isFile() || st.size > 64 * 1024) return [];
			const raw = JSON.parse(readFileSync(path.join(this.#dir, 'bin.json'), 'utf8')) as {v?: number; binaries?: BinaryInfo[]};
			return raw.v === 1 && Array.isArray(raw.binaries) ? raw.binaries.filter(b => isTarget(b.target) && /^[0-9a-f]{64}$/.test(b.sha256)) : [];
		} catch {
			return [];
		}
	}

	/** The bytes of a target, checked against the recorded hash; undefined when missing or changed on disk. */
	read(target: Target): Buffer | undefined {
		const info = this.list().find(b => b.target === target);
		if (!info) return undefined;
		try {
			const file = path.join(this.#dir, `yena-doer-${target}`);
			if (!lstatSync(file).isFile()) return undefined;
			const bytes = readFileSync(file);
			return createHash('sha256').update(bytes).digest('hex') === info.sha256 ? bytes : undefined;
		} catch {
			return undefined;
		}
	}

	add(target: Target, bytes: Buffer, meta: {version: string; source: 'release' | 'build'}): BinaryInfo {
		if (bytes.length > BINARY_MAX) throw new Error(`a yena-doer program is at most ${BINARY_MAX / 1024 / 1024} MiB`);
		const bad = checkBinary(target, bytes);
		if (bad) throw new Error(`${target}: ${bad}`);
		mkdirSync(this.#dir, {recursive: true, mode: 0o700});
		const write = (name: string, data: string | Buffer): void => {
			const tmp = path.join(this.#dir, `.${name}.${randomBytes(6).toString('hex')}.tmp`);
			writeFileSync(tmp, data, {mode: 0o600, flag: 'wx'});
			renameSync(tmp, path.join(this.#dir, name));
		};
		write(`yena-doer-${target}`, bytes);
		const info: BinaryInfo = {target, sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, version: meta.version, source: meta.source, addedAt: new Date().toISOString()};
		write('bin.json', JSON.stringify({v: 1, binaries: [...this.list().filter(b => b.target !== target), info]}));
		return info;
	}

	remove(target: Target): void {
		rmSync(path.join(this.#dir, `yena-doer-${target}`), {force: true});
		mkdirSync(this.#dir, {recursive: true, mode: 0o700});
		writeFileSync(path.join(this.#dir, 'bin.json'), JSON.stringify({v: 1, binaries: this.list().filter(b => b.target !== target)}), {mode: 0o600});
	}
}
