import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import type {CommandContext} from '../../../src/api.js';
import {createDoerCommand} from '../src/commands.js';
import {noopLog} from '../src/log.js';
import {OutputTail} from '../src/output.js';
import {MetaStore} from '../src/store.js';
import {parseTarget} from '../src/target.js';
import {buildFrame, OP, parseFrame} from '../src/ws/frames.js';
import {RateGate} from '../src/ws/rate.js';
import {accountsWith, fakeCredentials} from './helpers.js';

test('targets name a doer, a folder and a path inside it', () => {
	assert.deepEqual(parseTarget('mac:web/src/a.ts'), {doer: 'mac', folder: 'web', path: 'src/a.ts'});
	assert.deepEqual(parseTarget('mac:web'), {doer: 'mac', folder: 'web', path: ''});
	for (const bad of ['web', ':web', 'Mac:web', 'mac:', 'mac:web/../x', 'mac:web//x', 'mac:web/./x', 'mac:we b']) assert.throws(() => parseTarget(bad), Error, bad);
	assert.throws(() => parseTarget('mac:web', true), /Name a file/);
});

const masked = (op: number, payload: Buffer, fin = true): Buffer => {
	const f = buildFrame(op, payload);
	const head = f.subarray(0, f.length - payload.length);
	head[0] = (head[0] as number) & (fin ? 0xff : 0x7f);
	head[1] = (head[1] as number) | 0x80;
	const mask = Buffer.from([1, 2, 3, 4]);
	return Buffer.concat([head, mask, Buffer.from(payload.map((b, i) => b ^ (mask[i & 3] as number)))]);
};

test('frames: binary is read, text 1003, unmasked or fragmented 1002, oversize 1009', () => {
	const r = parseFrame(masked(OP.binary, Buffer.from('hi')), 65_535);
	assert.ok('frame' in r && r.frame.payload.toString() === 'hi');
	assert.deepEqual(parseFrame(masked(OP.text, Buffer.from('x')), 65_535), {close: 1003});
	assert.deepEqual(parseFrame(buildFrame(OP.binary, Buffer.from('x')), 65_535), {close: 1002});
	assert.deepEqual(parseFrame(masked(OP.binary, Buffer.from('x'), false), 65_535), {close: 1002});
	assert.deepEqual(parseFrame(masked(OP.binary, Buffer.alloc(70_000)), 65_535), {close: 1009});
	assert.deepEqual(parseFrame(masked(OP.binary, Buffer.from('hello')).subarray(0, 4), 65_535), {need: true});
});

test('the rate gate caps sockets per IP and blocks after failed handshakes', () => {
	let now = 0;
	const g = new RateGate(() => now);
	for (let i = 0; i < 2; i++) assert.ok(g.admit('1.1.1.1'));
	assert.equal(g.admit('1.1.1.1'), false, 'two unauthenticated sockets per IP');
	for (let i = 0; i < 2; i++) g.release('1.1.1.1');
	for (let i = 0; i < 5; i++) g.fail('2.2.2.2');
	assert.equal(g.admit('2.2.2.2'), false, 'blocked after five failures');
	now += 16 * 60_000;
	assert.ok(g.admit('2.2.2.2'));
});

test('a flood from many IPs fills the shared slots but not those of an IP where a doer signed in', () => {
	const g = new RateGate();
	g.trust('9.9.9.9');
	for (let i = 0; i < 16; i++) for (let k = 0; k < 2; k++) assert.ok(g.admit(`10.0.${i}.1`));
	assert.equal(g.admit('8.8.8.8'), false, 'the shared slots are full');
	assert.ok(g.admit('9.9.9.9'), 'the known IP still gets in');
});

test('the metadata store is private and refuses a symlink', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'doer-store-'));
	const s = new MetaStore(path.join(dir, 'data'));
	s.update('mac', {version: '0.1.0', platform: 'macos', arch: 'aarch64', lastSeen: 'now'});
	s.update('Bad Name', {version: 'x'});
	assert.deepEqual(Object.keys(s.read()), ['mac']);
	assert.equal(statSync(path.join(dir, 'data', 'doers.json')).mode & 0o777, 0o600);
	const other = path.join(dir, 'other');
	mkdirSync(other);
	writeFileSync(path.join(dir, 'elsewhere.json'), JSON.stringify({v: 1, doers: {x: {}}}));
	symlinkSync(path.join(dir, 'elsewhere.json'), path.join(other, 'doers.json'));
	assert.deepEqual(new MetaStore(other).read(), {});
	rmSync(dir, {recursive: true, force: true});
});

test('the output tail keeps the last lines and counts what it dropped', () => {
	const t = new OutputTail();
	for (let i = 0; i < 3000; i++) t.push(`line ${i}\n`);
	const lines = t.text().split('\n');
	assert.ok(lines.length <= 2001);
	assert.ok(t.droppedLines >= 999);
	assert.match(t.text(), /line 2999/);
});

test('the doer command: policies per subcommand, rotate-key refused for an assistant, usage errors', async () => {
	const cmd = createDoerCommand({accounts: accountsWith(fakeCredentials()), log: noopLog});
	assert.deepEqual(
		cmd.subcommands!.map(s => [s.name, s.agent]),
		[['status', 'safe'], ['read', 'safe'], ['write', 'safe'], ['bash', 'safe'], ['install', 'safe'], ['binaries', 'confirm'], ['rotate-key', 'deny']],
	);
	const printed: string[] = [];
	const ctx = {print: (t: string) => void printed.push(t), headless: true} as unknown as CommandContext;
	await cmd.run([], ctx);
	await assert.rejects(Promise.resolve(cmd.run(['rotate-key'], {...ctx, signal: new AbortController().signal})), /never for an assistant/);
	await assert.rejects(Promise.resolve(cmd.run(['read'], ctx)), (e: {kind?: string}) => e.kind === 'usage');
	await assert.rejects(Promise.resolve(cmd.run(['read', 'nope'], ctx)), (e: {kind?: string}) => e.kind === 'invalid');
	await assert.rejects(Promise.resolve(cmd.run(['list', 'mac:web'], ctx)), /Unknown subcommand/, 'bash ls lists');
	await assert.rejects(Promise.resolve(cmd.run(['bash', 'mac:web', '--timeout', '0', 'ls'], ctx)), /1 to 1800/);
	await assert.rejects(Promise.resolve(cmd.run(['bogus'], ctx)), /Unknown subcommand/);
});

test('the public entry stays pure: no React, Ink or node:http in its import graph', () => {
	const seen = new Set<string>();
	const visit = (file: string): void => {
		if (seen.has(file)) return;
		seen.add(file);
		// Type-only imports are erased before run time (the host contract's server types name node:http).
		const text = readFileSync(file, 'utf8').replace(/^(?:import|export) type [^;]*;/gm, '');
		for (const m of text.matchAll(/from '([^']+)'/g)) {
			const spec = m[1] as string;
			assert.ok(!/^(react|ink)$|node:http|\.tsx$|\/ui\//.test(spec), `${path.basename(file)} imports ${spec}`);
			if (spec.startsWith('.')) visit(path.resolve(path.dirname(file), spec.replace(/\.js$/, '.ts')));
		}
	};
	visit(new URL('../src/public.ts', import.meta.url).pathname);
	assert.ok(seen.size > 3);
});
