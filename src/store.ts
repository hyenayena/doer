import {lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync} from 'node:fs';
import path from 'node:path';

const FILE = 'doers.json';
const MAX = 256 * 1024;
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export type DoerMeta = {lastSeen: string; version: string; platform: string; arch: string; bash?: string; folders?: {name: string; net: boolean; confirm: boolean}[]};

/** `<data>/doers.json`: metadata only (never keys, codes or paths); 0600 in a 0700 folder, written atomically. */
export class MetaStore {
	readonly #dir: string;

	constructor(dir: string) {
		this.#dir = dir;
	}

	read(): Record<string, DoerMeta> {
		const file = path.join(this.#dir, FILE);
		try {
			const st = lstatSync(file);
			if (!st.isFile() || st.size > MAX) return {};
			const raw = JSON.parse(readFileSync(file, 'utf8')) as {v?: number; doers?: Record<string, DoerMeta>};
			if (raw.v !== 1 || typeof raw.doers !== 'object' || raw.doers === null) return {};
			return Object.fromEntries(Object.entries(raw.doers).filter(([k]) => NAME.test(k)));
		} catch {
			return {};
		}
	}

	update(name: string, patch: Partial<DoerMeta>): void {
		if (!NAME.test(name)) return;
		const all = this.read();
		all[name] = {...(all[name] ?? {lastSeen: '', version: '', platform: '', arch: ''}), ...patch};
		mkdirSync(this.#dir, {recursive: true, mode: 0o700});
		const tmp = path.join(this.#dir, `.${FILE}.${process.pid}.tmp`);
		writeFileSync(tmp, JSON.stringify({v: 1, doers: all}), {mode: 0o600, flag: 'w'});
		renameSync(tmp, path.join(this.#dir, FILE));
	}
}
