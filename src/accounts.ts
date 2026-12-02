import type {Credentials, Logger} from '../../../src/api.js';
import {generateKeyPair, publicOf} from './noise/primitives.js';
import {codeExpiry, parseCode, type Pairing} from './protocol/code.js';

export const DOER_KIND = 'doer';
export const SERVER_KIND = 'doer-server';
export const SERVER_ACCOUNT = 'doer-server';
const CACHE_MS = 5000;

export type AccountsState = 'ok' | 'no-credentials' | 'not-granted';
export type DoerAccount = {name: string; disabled: boolean; hasCode: boolean; hasPeer: boolean};
export type Peer = {v: 1; pub: string; host: string; pairedAt: string};

export class AccountsError extends Error {}

const isAccess = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as {code?: unknown}).code === 'CREDENTIAL_ACCESS';

/** Everything the doer module keeps in the account store: yena's server key, codes while pairing, peers after. */
export class Accounts {
	readonly #creds: Credentials | undefined;
	readonly #log: Logger;
	#state: AccountsState;
	#server: {priv: Buffer; pub: Buffer} | undefined;
	#cache: {at: number; list: DoerAccount[]} | undefined;
	#warned = false;
	readonly #now: () => number;

	constructor(creds: Credentials | undefined, log: Logger, now: () => number = Date.now) {
		this.#creds = creds;
		this.#log = log;
		this.#now = now;
		this.#state = creds?.available() ? 'ok' : 'no-credentials';
	}

	#redact(hex: string): void {
		this.#log.addRedactor?.(text => text.split(hex).join('[doer-server key]'));
	}

	get state(): AccountsState {
		return this.#state;
	}

	async #guard<T>(fn: (c: Credentials) => Promise<T>): Promise<T> {
		const c = this.#creds;
		if (!c || !c.available()) {
			this.#state = 'no-credentials';
			throw new AccountsError('the account store is not available');
		}
		try {
			const out = await fn(c);
			this.#state = 'ok';
			return out;
		} catch (e) {
			if (isAccess(e)) {
				this.#state = 'not-granted';
				if (!this.#warned) {
					this.#warned = true;
					this.#log.warn('doer accounts not granted');
				}
				throw new AccountsError('the doer module may not use doer accounts yet: account grant doer');
			}
			throw e;
		}
	}

	async serverKey(): Promise<{priv: Buffer; pub: Buffer}> {
		if (this.#server) return this.#server;
		return this.#guard(async c => {
			let hex = (await c.list(SERVER_KIND)).some(a => a.name === SERVER_ACCOUNT) ? await c.read(SERVER_ACCOUNT, 'private') : undefined;
			if (hex === undefined || !/^[0-9a-f]{64}$/.test(hex)) {
				if (!(await c.list(SERVER_KIND)).some(a => a.name === SERVER_ACCOUNT)) await c.create({name: SERVER_ACCOUNT, kind: SERVER_KIND});
				hex = generateKeyPair().priv.toString('hex');
				await c.write(SERVER_ACCOUNT, 'private', hex);
				this.#log.info('doer server key created');
			}
			this.#redact(hex);
			const priv = Buffer.from(hex, 'hex');
			this.#server = {priv, pub: publicOf(priv)};
			return this.#server;
		});
	}

	async doers(fresh = false): Promise<DoerAccount[]> {
		if (!fresh && this.#cache && this.#now() - this.#cache.at < CACHE_MS) return this.#cache.list;
		const list = await this.#guard(async c => (await c.list(DOER_KIND)).map(a => ({name: a.name, disabled: a.disabled, hasCode: a.secrets.includes('code'), hasPeer: a.secrets.includes('peer')})));
		this.#cache = {at: this.#now(), list};
		return list;
	}

	invalidate(): void {
		this.#cache = undefined;
	}

	/** The enabled doer account whose pending code has this pairing id, with the parsed code. */
	async pendingById(id: Buffer): Promise<{name: string; pairing: Pairing; expiry: 'ok' | 'expired' | 'too-far'} | undefined> {
		for (const a of await this.doers(true)) {
			if (a.disabled || !a.hasCode) continue;
			const code = await this.#guard(c => c.read(a.name, 'code'));
			if (code === undefined) continue;
			let p: Pairing;
			try {
				p = parseCode(code);
			} catch {
				continue;
			}
			if (p.id.equals(id)) return {name: a.name, pairing: p, expiry: codeExpiry(p, Math.floor(this.#now() / 1000))};
		}
		return undefined;
	}

	/** Pins of enabled, paired doers: doer public key (hex) -> account name. */
	async pins(): Promise<Map<string, {name: string; peer: Peer}>> {
		const out = new Map<string, {name: string; peer: Peer}>();
		for (const a of await this.doers(true)) {
			if (a.disabled || !a.hasPeer) continue;
			const peer = await this.peerOf(a.name);
			if (peer) out.set(peer.pub, {name: a.name, peer});
		}
		return out;
	}

	async peerOf(name: string): Promise<Peer | undefined> {
		const raw = await this.#guard(c => c.read(name, 'peer'));
		if (raw === undefined) return undefined;
		try {
			const p = JSON.parse(raw) as Peer;
			return p.v === 1 && /^[0-9a-f]{64}$/.test(p.pub) ? p : undefined;
		} catch {
			return undefined;
		}
	}

	/** Saves the pin first, then burns the code: a crash in between leaves a paired doer with a dead code. */
	async completePairing(name: string, doerPub: Buffer, host: string): Promise<void> {
		const peer: Peer = {v: 1, pub: doerPub.toString('hex'), host, pairedAt: new Date(this.#now()).toISOString()};
		await this.#guard(async c => {
			await c.write(name, 'peer', JSON.stringify(peer));
			await c.write(name, 'code', undefined);
		});
		this.invalidate();
	}

	/** A new server key: every doer's pin is cleared, so each one pairs again. */
	async rotateServerKey(): Promise<number> {
		return this.#guard(async c => {
			const hex = generateKeyPair().priv.toString('hex');
			if (!(await c.list(SERVER_KIND)).some(a => a.name === SERVER_ACCOUNT)) await c.create({name: SERVER_ACCOUNT, kind: SERVER_KIND});
			await c.write(SERVER_ACCOUNT, 'private', hex);
			this.#redact(hex);
			this.#server = {priv: Buffer.from(hex, 'hex'), pub: publicOf(Buffer.from(hex, 'hex'))};
			let cleared = 0;
			for (const a of await c.list(DOER_KIND)) {
				if (a.secrets.includes('peer')) {
					await c.write(a.name, 'peer', undefined);
					cleared++;
				}
			}
			this.invalidate();
			return cleared;
		});
	}
}
