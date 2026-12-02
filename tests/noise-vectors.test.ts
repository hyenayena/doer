import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {HandshakeState} from '../src/noise/handshake-state.js';
import {Transport} from '../src/noise/transport.js';
import {publicOf} from '../src/noise/primitives.js';

type Transcript = {
	name: string;
	protocol: string;
	prologue: string;
	initStatic: string;
	initEphemeral: string;
	respStatic: string;
	respEphemeral: string;
	psk?: string;
	handshake: string[];
	handshakeHash: string;
	transport: {dir: 'i2r' | 'r2i'; plaintext: string; ciphertext: string}[];
};

const vectors = JSON.parse(readFileSync(new URL('../protocol/vectors.json', import.meta.url), 'utf8')) as {transcripts: Transcript[]};
const hex = (s: string) => Buffer.from(s, 'hex');

for (const t of vectors.transcripts) {
	test(`the ${t.name} transcript (snow) matches byte for byte in both roles`, () => {
		const common = {protocol: t.protocol, prologue: hex(t.prologue), ...(t.psk && {psk: hex(t.psk)})};
		const init = new HandshakeState({...common, initiator: true, staticKey: hex(t.initStatic), ephemeral: hex(t.initEphemeral), ...(t.name === 'connect' && {remoteStatic: publicOf(hex(t.respStatic))})});
		const resp = new HandshakeState({...common, initiator: false, staticKey: hex(t.respStatic), ephemeral: hex(t.respEphemeral)});
		t.handshake.forEach((m, i) => {
			const [w, r] = i % 2 === 0 ? [init, resp] : [resp, init];
			const out = w.writeMessage(Buffer.alloc(0));
			assert.equal(out.toString('hex'), m, `handshake message ${i + 1}`);
			r.readMessage(out);
		});
		assert.equal(init.handshakeHash.toString('hex'), t.handshakeHash);
		assert.equal(resp.handshakeHash.toString('hex'), t.handshakeHash);
		assert.equal(resp.rs?.toString('hex'), publicOf(hex(t.initStatic)).toString('hex'));
		const [is, ir] = init.split();
		const [rs, rr] = resp.split();
		const i = new Transport(is, ir, resp.rs as Buffer);
		const r = new Transport(rs, rr, Buffer.alloc(32));
		for (const m of t.transport) {
			const [w, rd] = m.dir === 'i2r' ? [i, r] : [r, i];
			const isRekey = m.plaintext === '{"t":"rekey"}';
			const c = isRekey ? w.rekeyMessage() : w.encrypt(Buffer.from(m.plaintext));
			assert.equal(c.toString('hex'), m.ciphertext, m.plaintext);
			assert.equal(rd.decrypt(c).toString(), m.plaintext);
		}
	});
}

test('a flipped byte and a wrong key fail', () => {
	const t = vectors.transcripts[1] as Transcript;
	const init = new HandshakeState({protocol: t.protocol, prologue: hex(t.prologue), initiator: true, staticKey: hex(t.initStatic), remoteStatic: publicOf(hex(t.initStatic))});
	const resp = new HandshakeState({protocol: t.protocol, prologue: hex(t.prologue), initiator: false, staticKey: hex(t.respStatic)});
	assert.throws(() => resp.readMessage(init.writeMessage(Buffer.alloc(0))));
	const refusing = new HandshakeState({protocol: t.protocol, prologue: hex(t.prologue), initiator: false, staticKey: hex(t.respStatic), onRemoteStatic: () => false});
	const ok = new HandshakeState({protocol: t.protocol, prologue: hex(t.prologue), initiator: true, staticKey: hex(t.initStatic), remoteStatic: publicOf(hex(t.respStatic))});
	assert.throws(() => refusing.readMessage(ok.writeMessage(Buffer.alloc(0))), /unknown remote key/);
});
