import {createHash, randomBytes} from 'node:crypto';

/** What one install token allows: an hour, a few installer and program downloads (a retry or two). */
export const INSTALL_TOKEN = {ttlMs: 60 * 60_000, scripts: 5, binaries: 5, max: 16} as const;
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

type Entry = {expires: number; scripts: number; binaries: number};

const hash = (token: string): string => createHash('sha256').update(token).digest('hex');

/**
 * The install routes are public (a new machine has no sign-in), so each "doer install" line carries a token: without
 * one nobody can fetch the installer or the programs, or use up the download caps. Only hashes are kept, in memory.
 */
export class InstallTokens {
	readonly #tokens = new Map<string, Entry>();
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	#prune(): void {
		const now = this.#now();
		for (const [k, e] of this.#tokens) if (e.expires <= now) this.#tokens.delete(k);
	}

	issue(): string {
		this.#prune();
		if (this.#tokens.size >= INSTALL_TOKEN.max) this.#tokens.delete(this.#tokens.keys().next().value as string);
		const token = randomBytes(16).toString('base64url');
		this.#tokens.set(hash(token), {expires: this.#now() + INSTALL_TOKEN.ttlMs, scripts: INSTALL_TOKEN.scripts, binaries: INSTALL_TOKEN.binaries});
		return token;
	}

	/** Spends one use of this kind; false for an unknown, expired or used-up token. */
	use(token: string | undefined, kind: 'script' | 'binary'): boolean {
		if (token === undefined || !TOKEN_RE.test(token)) return false;
		this.#prune();
		const e = this.#tokens.get(hash(token));
		if (!e) return false;
		const left = kind === 'script' ? e.scripts : e.binaries;
		if (left <= 0) return false;
		if (kind === 'script') e.scripts--;
		else e.binaries--;
		return true;
	}
}
