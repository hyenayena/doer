import type {Logger} from '../../../src/api.js';
import type {Accounts} from './accounts.js';
import {LIMITS} from './limits.js';
import {CONNECT_PROTOCOL, HandshakeState, PAIR_PROTOCOL} from './noise/handshake-state.js';
import {Transport} from './noise/transport.js';
import {fingerprint} from './protocol/fingerprint.js';
import {parseHello, prologue} from './protocol/hello.js';
import {Inbox} from './queue.js';
import type {RateGate} from './ws/rate.js';
import type {WsConnection} from './ws/socket.js';

export type Authenticated = {name: string; transport: Transport; mode: 'pair' | 'connect'; inbox: Inbox; fingerprint?: string; host?: string};

type Failure = 'timeout' | 'hello' | 'decrypt' | 'unknown-doer' | 'expired' | 'key-mismatch' | 'limit' | 'not-granted';

class Fail extends Error {
	constructor(readonly reason: Failure, readonly counted = true) {
		super(reason);
	}
}

/** Drives one upgraded socket to an authenticated doer, or closes it (4001, no detail; 4004 for an unknown pairing). */
export async function handshake(ws: WsConnection, accounts: Accounts, gate: RateGate, log: Logger): Promise<Authenticated | undefined> {
	const inbox = new Inbox(ws);
	const deadline = Date.now() + LIMITS.handshakeMs;
	let mode: 'pair' | 'connect' | undefined;
	try {
		const first = await inbox.next(Math.min(deadline, Date.now() + LIMITS.helloMs));
		if (!first) throw new Fail('timeout');
		const hello = parseHello(first);
		if (!hello) {
			ws.close(1002);
			throw new Fail('hello');
		}
		mode = hello.mode;
		let server: {priv: Buffer; pub: Buffer};
		try {
			server = await accounts.serverKey();
		} catch {
			throw new Fail('not-granted', false);
		}
		const pro = prologue(hello.bytes);
		const read = async (): Promise<Buffer> => {
			const m = await inbox.next(deadline);
			if (!m) throw new Fail('timeout');
			if (m.length > LIMITS.handshakeMessage) throw new Fail('limit');
			return m;
		};
		if (hello.mode === 'pair') {
			const pending = await accounts.pendingById(hello.id);
			if (!pending) {
				ws.close(4004);
				throw new Fail('unknown-doer', false);
			}
			if (pending.expiry !== 'ok') throw new Fail('expired');
			const hs = new HandshakeState({protocol: PAIR_PROTOCOL, initiator: false, prologue: pro, staticKey: server.priv, psk: pending.pairing.psk});
			try {
				hs.readMessage(await read());
				ws.send(hs.writeMessage(Buffer.alloc(0)));
				hs.readMessage(await read());
			} catch (e) {
				throw e instanceof Fail ? e : new Fail('decrypt');
			}
			if (!hs.rs?.equals(pending.pairing.doerPub)) throw new Fail('key-mismatch');
			const [send, recv] = hs.split();
			await accounts.completePairing(pending.name, hs.rs, pending.pairing.host);
			gate.release(ws.remote);
			gate.trust(ws.remote);
			return {name: pending.name, transport: new Transport(send, recv, hs.rs), mode: 'pair', inbox, fingerprint: fingerprint(server.pub, hs.rs), host: pending.pairing.host};
		}
		const pins = await accounts.pins();
		const hs = new HandshakeState({protocol: CONNECT_PROTOCOL, initiator: false, prologue: pro, staticKey: server.priv, onRemoteStatic: pub => pins.has(pub.toString('hex'))});
		try {
			hs.readMessage(await read());
		} catch (e) {
			throw e instanceof Fail ? e : new Fail(/unknown remote/.test(String(e)) ? 'unknown-doer' : 'decrypt');
		}
		ws.send(hs.writeMessage(Buffer.alloc(0)));
		const [send, recv] = hs.split();
		const doer = pins.get((hs.rs as Buffer).toString('hex'));
		if (!doer) throw new Fail('unknown-doer');
		gate.release(ws.remote);
		gate.trust(ws.remote);
		return {name: doer.name, transport: new Transport(send, recv, hs.rs as Buffer), mode: 'connect', inbox, host: doer.peer.host};
	} catch (e) {
		const f = e instanceof Fail ? e : new Fail('decrypt');
		gate.release(ws.remote);
		if (f.counted) gate.fail(ws.remote);
		if (f.reason !== 'unknown-doer' || f.counted) log.info('doer handshake failed', {reason: f.reason, ...(mode && {mode}), ip: ws.remote});
		if (!ws.closed) ws.close(4001);
		return undefined;
	}
}
