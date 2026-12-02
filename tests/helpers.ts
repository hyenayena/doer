import {createHash} from 'node:crypto';
import type {CredentialAccount, Credentials} from '../../../src/api.js';
import {Accounts} from '../src/accounts.js';
import {noopLog} from '../src/log.js';
import {CONNECT_PROTOCOL, HandshakeState, PAIR_PROTOCOL} from '../src/noise/handshake-state.js';
import {generateKeyPair} from '../src/noise/primitives.js';
import {Transport} from '../src/noise/transport.js';
import {prologue} from '../src/protocol/hello.js';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function base32(bytes: Buffer): string {
	let out = '';
	let acc = 0;
	let bits = 0;
	for (const b of bytes) {
		acc = (acc << 8) | b;
		bits += 8;
		while (bits >= 5) {
			bits -= 5;
			out += ALPHABET[(acc >> bits) & 31];
		}
		acc &= (1 << bits) - 1;
	}
	if (bits > 0) out += ALPHABET[(acc << (5 - bits)) & 31];
	return out;
}

export function encodeCode(p: {doerPub: Buffer; psk: Buffer; id: Buffer; expires: number; host: string}): string {
	const exp = Buffer.alloc(4);
	exp.writeUInt32BE(p.expires);
	const host = Buffer.from(p.host);
	const payload = Buffer.concat([Buffer.from([1]), p.doerPub, p.psk, p.id, exp, Buffer.from([host.length]), host]);
	const sum = createHash('sha256').update('yena-doer code v1\0').update(payload).digest().subarray(0, 4);
	return `YD1-${base32(Buffer.concat([payload, sum])).match(/.{1,8}/g)!.join('-')}`;
}

/** An in-memory account store with the doer kinds, like the account module's provider. */
export function fakeCredentials(opts: {granted?: boolean} = {}): Credentials & {store: Map<string, {kind: string; disabled: boolean; secrets: Record<string, string>}>} {
	const store = new Map<string, {kind: string; disabled: boolean; secrets: Record<string, string>}>();
	const deny = () => {
		if (opts.granted === false) throw Object.assign(new Error('not granted'), {code: 'CREDENTIAL_ACCESS'});
	};
	const view = (name: string): CredentialAccount => {
		const a = store.get(name)!;
		return {name, kind: a.kind, fields: {}, secrets: Object.keys(a.secrets), disabled: a.disabled, missing: []};
	};
	return {
		store,
		available: () => true,
		grants: async () => [],
		list: async kind => (deny(), [...store.keys()].filter(n => kind === undefined || store.get(n)!.kind === kind).map(view)),
		read: async (name, field) => (deny(), store.get(name)?.secrets[field]),
		write: async (name, field, value) => {
			deny();
			const a = store.get(name);
			if (!a) throw new Error(`no account ${name}`);
			if (value === undefined) delete a.secrets[field];
			else a.secrets[field] = value;
		},
		create: async input => {
			deny();
			store.set(input.name, {kind: input.kind, disabled: false, secrets: {}});
			return view(input.name);
		},
		remove: async name => void store.delete(name),
	};
}

export const accountsWith = (creds: Credentials) => new Accounts(creds, noopLog);

/** A doer built from the module's own Noise code, speaking over Node's WebSocket client. */
export class FakeDoer {
	readonly key = generateKeyPair();
	ws!: WebSocket;
	transport: Transport | undefined;
	readonly inbox: Buffer[] = [];
	#waiters: Array<(b: Buffer | undefined) => void> = [];
	closeCode: number | undefined;

	async open(url: string): Promise<void> {
		this.ws = new WebSocket(url);
		this.ws.binaryType = 'arraybuffer';
		this.ws.onmessage = ev => {
			const b = Buffer.from(ev.data as ArrayBuffer);
			const w = this.#waiters.shift();
			if (w) w(b);
			else this.inbox.push(b);
		};
		this.ws.onclose = ev => {
			this.closeCode = ev.code;
			for (const w of this.#waiters.splice(0)) w(undefined);
		};
		await new Promise<void>((resolve, reject) => {
			this.ws.onopen = () => resolve();
			this.ws.onerror = () => reject(new Error('ws error'));
		});
	}

	next(ms = 3000): Promise<Buffer | undefined> {
		const b = this.inbox.shift();
		if (b) return Promise.resolve(b);
		if (this.closeCode !== undefined) return Promise.resolve(undefined);
		return new Promise(resolve => {
			const t = setTimeout(() => resolve(undefined), ms);
			this.#waiters.push(v => {
				clearTimeout(t);
				resolve(v);
			});
		});
	}

	async handshake(hello: Buffer, opts: {psk?: Buffer; pin?: Buffer}): Promise<boolean> {
		this.ws.send(new Uint8Array(hello));
		const hs = new HandshakeState({protocol: opts.psk ? PAIR_PROTOCOL : CONNECT_PROTOCOL, initiator: true, prologue: prologue(hello), staticKey: this.key.priv, ...(opts.psk && {psk: opts.psk}), ...(opts.pin && {remoteStatic: opts.pin})});
		while (!hs.finished) {
			if (hs.myTurn) this.ws.send(new Uint8Array(hs.writeMessage(Buffer.alloc(0))));
			else {
				const m = await this.next();
				if (!m) return false;
				hs.readMessage(m);
			}
		}
		const [send, recv] = hs.split();
		this.transport = new Transport(send, recv, hs.rs as Buffer);
		return true;
	}

	send(v: unknown): void {
		this.ws.send(new Uint8Array(this.transport!.encrypt(Buffer.from(JSON.stringify(v)))));
	}

	async read(): Promise<Record<string, unknown> | undefined> {
		for (;;) {
			const m = await this.next();
			if (!m) return undefined;
			const v = JSON.parse(this.transport!.decrypt(m).toString()) as Record<string, unknown>;
			if (v['t'] !== 'rekey') return v;
		}
	}

	hello(): void {
		this.send({t: 'hello', doer: '0.1.0', proto: 1, platform: 'linux', arch: 'x86_64'});
	}
}
