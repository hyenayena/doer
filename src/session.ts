import type {Logger} from '../../../src/api.js';
import type {Authenticated} from './handshake.js';
import {LIMITS} from './limits.js';
import {readFromDoer, type FromDoer} from './protocol/messages.js';
import {scanText, StreamScanner, type WsConnection} from './deps/host.js';

export class DoerError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
	}
}

export type DoerHello = Extract<FromDoer, {t: 'hello'}>;
export type CallEvent = {kind: 'output'; stream: 'stdout' | 'stderr'; data: string};
// `ask` answers the doer's questions (.yenarules ask rules, autorun files, folders allowed with --confirm); without it every answer is no.
export type CallOptions = {signal?: AbortSignal; onEvent?: (e: CallEvent) => void; ask?: (question: string) => Promise<boolean>; upload?: Buffer};
export type CallResult = {data: Record<string, unknown>; bytes: Buffer};

type Pending = {op: string; resolve: (r: CallResult) => void; reject: (e: DoerError) => void; opts: CallOptions; chunks: Buffer[]; size: number; seq: number};

/** One authenticated doer: replies only to calls yena opened; anything else closes the session. */
export class DoerSession {
	readonly name: string;
	readonly mode: 'pair' | 'connect';
	readonly fingerprint: string | undefined;
	readonly host: string | undefined;
	hello: DoerHello | undefined;
	readonly #ws: WsConnection;
	readonly #auth: Authenticated;
	readonly #log: Logger;
	readonly #calls = new Map<string, Pending>();
	readonly #scanner = new StreamScanner();
	#next = 1;
	#closedListeners: Array<() => void> = [];

	constructor(auth: Authenticated, ws: WsConnection, log: Logger) {
		this.#auth = auth;
		this.#ws = ws;
		this.#log = log;
		this.name = auth.name;
		this.mode = auth.mode;
		this.fingerprint = auth.fingerprint;
		this.host = auth.host;
	}

	get closed(): boolean {
		return this.#ws.closed;
	}

	onClose(fn: () => void): void {
		if (this.closed) fn();
		else this.#closedListeners.push(fn);
	}

	#send(msg: Record<string, unknown>): void {
		const text = JSON.stringify(msg);
		const t = this.#auth.transport;
		this.#ws.send(t.encrypt(Buffer.from(text)));
		if (t.dueRekey()) this.#ws.send(t.rekeyMessage());
	}

	/** Waits for the doer's hello (5 s) and welcomes it. */
	async start(serverVersion: string): Promise<DoerHello | undefined> {
		const m = await this.#auth.inbox.next(Date.now() + LIMITS.appHelloMs);
		const msg = m && this.#decrypt(m);
		if (!msg || msg.t !== 'hello') {
			this.close(1002, 'no hello');
			return undefined;
		}
		this.hello = msg;
		this.#send({t: 'welcome', server: serverVersion});
		this.#auth.inbox.onClose = () => this.#ended();
		this.#auth.inbox.stream(b => this.#message(b));
		if (this.#auth.inbox.closed) this.#ended();
		return msg;
	}

	#decrypt(b: Buffer): FromDoer | undefined {
		try {
			return readFromDoer(this.#auth.transport.decrypt(b).toString('utf8'));
		} catch {
			return undefined;
		}
	}

	#message(b: Buffer): void {
		const msg = this.#decrypt(b);
		if (!msg) return this.close(1002, 'a malformed message');
		if (msg.t === 'rekey') return;
		if (msg.t === 'hello') return this.close(1002, 'a second hello');
		const call = this.#calls.get(msg.id);
		if (!call) return this.close(1002, 'a message for no open call');
		const hit = msg.t === 'data' ? this.#scanner.scan(`${msg.id}/data`, Buffer.from(msg.b64, 'base64')) : msg.t === 'event' && msg.kind === 'output' ? this.#scanner.scan(`${msg.id}/${msg.stream}`, Buffer.from(msg.data)) : scanText(JSON.stringify(msg));
		if (hit) {
			this.#log.warn('doer message blocked', {doer: this.name, direction: 'in', pattern: hit, op: call.op});
			this.#send({t: 'cancel', id: msg.id});
			return this.#finish(msg.id, new DoerError('blocked', `the secret scanner stopped it (${hit})`));
		}
		switch (msg.t) {
			case 'event':
				if (msg.kind === 'output') call.opts.onEvent?.({kind: 'output', stream: msg.stream, data: msg.data});
				else this.#answer(msg.id, call, msg.data);
				return;
			case 'data': {
				if (msg.seq !== call.seq) return this.close(1002, 'data out of order');
				const bytes = Buffer.from(msg.b64, 'base64');
				call.seq++;
				call.size += bytes.length;
				if (call.size > LIMITS.readMax + LIMITS.chunkMax) return this.close(1002, 'too much data');
				call.chunks.push(bytes);
				return;
			}
			case 'result':
				this.#calls.delete(msg.id);
				this.#scanner.forget(`${msg.id}/`);
				call.resolve({data: msg.data, bytes: Buffer.concat(call.chunks)});
				return;
			case 'error':
				return this.#finish(msg.id, new DoerError(msg.code, msg.message));
		}
	}

	#answer(id: string, call: Pending, question: string): void {
		const ask = call.opts.ask;
		void (ask ? ask(question).catch(err => (this.#log.warn('doer question not asked; taken as no', {doer: this.name, err}), false)) : Promise.resolve(false)).then(yes => {
			this.#log.info('doer question answered', {doer: this.name, op: call.op, yes: yes === true});
			if (this.#calls.get(id) === call && !this.closed) this.#send({t: 'answer', id, yes: yes === true});
		});
	}

	#finish(id: string, e: DoerError): void {
		const call = this.#calls.get(id);
		if (!call) return;
		this.#calls.delete(id);
		this.#scanner.forget(`${id}/`);
		call.reject(e);
	}

	call(op: string, args: Record<string, unknown>, opts: CallOptions = {}): Promise<CallResult> {
		if (this.closed) return Promise.reject(new DoerError('disconnected', `${this.name} is not connected`));
		if (this.#calls.size >= LIMITS.activeCalls) return Promise.reject(new DoerError('busy', `${this.name} already runs ${LIMITS.activeCalls} calls`));
		const id = `c${this.#next++}`;
		const message = {t: 'call', id, op, args};
		const hit = scanText(JSON.stringify(message)) ?? (opts.upload ? new StreamScanner().scan('u', opts.upload) : undefined);
		if (hit) {
			this.#log.warn('doer message blocked', {doer: this.name, direction: 'out', pattern: hit, op});
			return Promise.reject(new DoerError('blocked', `the secret scanner stopped it (${hit})`));
		}
		return new Promise<CallResult>((resolve, reject) => {
			this.#calls.set(id, {op, resolve, reject, opts, chunks: [], size: 0, seq: 0});
			opts.signal?.addEventListener(
				'abort',
				() => {
					if (!this.#calls.has(id)) return;
					if (!this.closed) this.#send({t: 'cancel', id});
				},
				{once: true},
			);
			this.#send(message);
			if (opts.upload) {
				const up = opts.upload;
				let seq = 0;
				for (let at = 0; at < up.length || seq === 0; at += LIMITS.chunkMax) {
					const part = up.subarray(at, at + LIMITS.chunkMax);
					this.#send({t: 'data', id, seq: seq++, b64: part.toString('base64'), last: at + LIMITS.chunkMax >= up.length});
				}
			}
		});
	}

	close(code: number, why?: string): void {
		if (why) this.#log.info('doer session closed', {doer: this.name, code, why});
		this.#ws.close(code);
		this.#ended();
	}

	#ended(): void {
		for (const id of [...this.#calls.keys()]) this.#finish(id, new DoerError('disconnected', `${this.name} disconnected`));
		const fns = this.#closedListeners;
		this.#closedListeners = [];
		for (const f of fns) f();
	}
}
