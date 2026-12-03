import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, before, test} from 'node:test';
import {handshake} from '../src/handshake.js';
import {noopLog} from '../src/log.js';
import {doerBash, doerList, doerRead, doerWrite} from '../src/ops.js';
import {admit, configure, liveSessions} from '../src/registry.js';
import {MetaStore} from '../src/store.js';
import {upgradeHandler} from '../src/ws/http.js';
import {createServer} from 'node:http';
import {RateGate} from '../src/ws/rate.js';
import {hello} from './hello-bytes.js';
import {accountsWith, encodeCode, FakeDoer, fakeCredentials} from './helpers.js';

const dir = mkdtempSync(path.join(tmpdir(), 'doer-server-'));
const creds = fakeCredentials();
const accounts = accountsWith(creds);
const gate = new RateGate();
// Stands in for the web module, which routes upgrades to /doer to this handler.
const server = createServer((_q, r) => r.writeHead(404).end());
server.on('upgrade', upgradeHandler(gate, ws => void handshake(ws, accounts, gate, noopLog).then(a => (a ? admit(a, ws) : undefined))));
let base = '';

before(async () => {
	configure({accounts, store: new MetaStore(dir), log: noopLog, version: '0.1.0'});
	await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
	base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
	for (const s of liveSessions().values()) s.close(1001);
	server.close();
	rmSync(dir, {recursive: true, force: true});
});

const tick = (ms = 50) => new Promise(r => setTimeout(r, ms));

async function paired(name: string): Promise<{doer: FakeDoer; pin: Buffer}> {
	const doer = new FakeDoer();
	const psk = Buffer.alloc(32, 7);
	const id = Buffer.from(name.padEnd(8, '0').slice(0, 8));
	await creds.create({name, kind: 'doer'});
	await creds.write(name, 'code', encodeCode({doerPub: doer.key.pub, psk, id, expires: Math.floor(Date.now() / 1000) + 600, host: `ws://${base}/doer`}));
	await doer.open(`ws://${base}/doer`);
	assert.ok(await doer.handshake(hello('pair', id), {psk}));
	doer.hello();
	assert.equal((await doer.read())?.['t'], 'welcome');
	const pin = doer.transport!.remoteStatic;
	doer.ws.close();
	await tick();
	const a = creds.store.get(name)!;
	assert.equal(a.secrets['code'], undefined, 'the code is burnt');
	assert.equal(JSON.parse(a.secrets['peer']!).pub, doer.key.pub.toString('hex'));
	return {doer, pin};
}

async function connected(name: string): Promise<FakeDoer> {
	const {doer: first, pin} = await paired(name);
	const doer = new FakeDoer();
	Object.assign(doer, {key: first.key});
	await doer.open(`ws://${base}/doer`);
	assert.ok(await doer.handshake(hello('connect'), {pin}));
	doer.hello();
	assert.equal((await doer.read())?.['t'], 'welcome');
	const st = await doer.read();
	assert.equal(st?.['op'], 'status', 'yena asks for the status first');
	doer.send({t: 'result', id: st!['id'], data: {bash: 'bwrap', folders: [{name: 'web', net: false, confirm: false}]}});
	await tick();
	assert.ok(liveSessions().has(name));
	return doer;
}

test('a doer pairs with its code, then connects with IK and serves calls', async () => {
	const doer = await connected('mac');
	const listing = doerList({doer: 'mac', folder: 'web', path: ''});
	const call = await doer.read();
	assert.deepEqual([call?.['op'], call?.['args']], ['list', {folder: 'web', path: ''}]);
	doer.send({t: 'result', id: call!['id'], data: {entries: [{name: 'a.txt', type: 'file', size: 3, mtime: 1}], truncated: false}});
	assert.equal((await listing).entries[0]?.name, 'a.txt');

	const reading = doerRead({doer: 'mac', folder: 'web', path: 'a.txt'});
	const rc = await doer.read();
	doer.send({t: 'data', id: rc!['id'], seq: 0, b64: Buffer.from('hey').toString('base64')});
	doer.send({t: 'result', id: rc!['id'], data: {size: 3, eof: true, sha256: '74a1e4cf0d6fff0cae04d1fb7e0e1b19bd6d6fc8a5c8a1a5e3d0b0e5b6c1bb47'}});
	await assert.rejects(reading, /sha256/, 'a wrong hash is caught');

	const asked: string[] = [];
	const writing = doerWrite({doer: 'mac', folder: 'web', path: 'b.txt'}, Buffer.from('hello\n'), 'create', {ask: async q => (asked.push(q), true)});
	const wc = await doer.read();
	const chunk = await doer.read();
	assert.equal(Buffer.from(chunk!['b64'] as string, 'base64').toString(), 'hello\n');
	assert.equal(chunk!['last'], true);
	doer.send({t: 'event', id: wc!['id'], kind: 'ask', data: 'Write web/b.txt? It is an autorun file.'});
	assert.deepEqual(await doer.read(), {t: 'answer', id: wc!['id'], yes: true}, 'the user answers in yena, the doer hears it');
	assert.deepEqual(asked, ['Write web/b.txt? It is an autorun file.']);
	doer.send({t: 'result', id: wc!['id'], data: {size: 6, created: true}});
	assert.deepEqual(await writing, {size: 6, created: true});

	const unasked = doerRead({doer: 'mac', folder: 'web', path: 'c.txt'});
	const uc = await doer.read();
	doer.send({t: 'event', id: uc!['id'], kind: 'ask', data: 'Read web/c.txt?'});
	assert.deepEqual(await doer.read(), {t: 'answer', id: uc!['id'], yes: false}, 'nobody to ask: no');
	doer.send({t: 'error', id: uc!['id'], code: 'refused', message: 'the user said no'});
	await assert.rejects(unasked, /said no/);

	const out: string[] = [];
	const running = doerBash({doer: 'mac', folder: 'web', path: ''}, 'ls', {onEvent: e => e.kind === 'output' && out.push(e.data)});
	const bc = await doer.read();
	doer.send({t: 'event', id: bc!['id'], kind: 'output', stream: 'stdout', data: 'a.txt\n'});
	doer.send({t: 'result', id: bc!['id'], data: {exit: 0, signal: null, timedOut: false, ms: 5, bytes: 6, truncated: false}});
	assert.equal((await running).exit, 0);
	assert.deepEqual(out, ['a.txt\n']);

	const leaking = doerBash({doer: 'mac', folder: 'web', path: ''}, 'cat x');
	const lc = await doer.read();
	doer.send({t: 'event', id: lc!['id'], kind: 'output', stream: 'stdout', data: 'sk-ant-api03-'});
	doer.send({t: 'event', id: lc!['id'], kind: 'output', stream: 'stdout', data: 'Zx8Yw7Vu6Ts5Rq4Po3Nm2'});
	await assert.rejects(leaking, (e: {code?: string}) => e.code === 'blocked');
	assert.equal((await doer.read())?.['t'], 'cancel', 'yena cancels the call on the doer');

	await assert.rejects(doerBash({doer: 'mac', folder: 'web', path: ''}, 'echo sk-ant-api03-Zx8Yw7Vu6Ts5Rq4Po3Nm2'), (e: {code?: string}) => e.code === 'blocked', 'outgoing secrets never leave yena');

	doer.send({t: 'result', id: 'nobody', data: {}});
	await tick(100);
	assert.ok(!liveSessions().has('mac'), 'an unsolicited message closes the session');
	await assert.rejects(doerList({doer: 'mac', folder: 'web', path: ''}), /not connected/);
});

test('an unknown key gets 4001, an unknown pairing id 4004, a disabled account is closed', async () => {
	const stranger = new FakeDoer();
	await stranger.open(`ws://${base}/doer`);
	const server = await accounts.serverKey();
	assert.equal(await stranger.handshake(hello('connect'), {pin: server.pub}), false);
	await tick();
	assert.equal(stranger.closeCode, 4001);
	const unknown = new FakeDoer();
	await unknown.open(`ws://${base}/doer`);
	assert.equal(await unknown.handshake(hello('pair', Buffer.from('nopairin')), {psk: Buffer.alloc(32)}), false);
	await tick();
	assert.equal(unknown.closeCode, 4004);
	await connected('pc');
	creds.store.get('pc')!.disabled = true;
	accounts.invalidate();
	await assert.rejects(doerList({doer: 'pc', folder: 'web', path: ''}), /disabled/);
});

test('a wrong path, an Origin header and a bad upgrade are refused', async () => {
	const raw = async (headers: string) =>
		await new Promise<string>(resolve => {
			const s = require_net().connect(Number(base.split(':')[1]), '127.0.0.1', () => s.write(`GET ${headers}\r\n\r\n`));
			let out = '';
			s.on('data', (d: Buffer) => (out += d.toString()));
			s.on('close', () => resolve(out));
		});
	const ws = 'Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==';
	assert.match(await raw(`/other HTTP/1.1\r\nHost: x\r\n${ws}`), /^HTTP\/1.1 404/);
	assert.match(await raw(`/doer HTTP/1.1\r\nHost: x\r\nOrigin: https://evil.example\r\n${ws}`), /^HTTP\/1.1 403/);
	assert.match(await raw(`/doer HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 8\r\nSec-WebSocket-Key: x`), /^HTTP\/1.1 400/);
});

import {createRequire} from 'node:module';
const require_net = () => createRequire(import.meta.url)('node:net') as typeof import('node:net');
