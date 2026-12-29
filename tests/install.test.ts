import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {createServer, type Server} from 'node:http';
import type {AddressInfo} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {after, test} from 'node:test';
import {fetchRelease, type Fetcher} from '../src/install/fetch.js';
import {baseFromRequest, installCommand, installScript, normalizeBase, sha256} from '../src/install/script.js';
import {RELEASE_KEYS} from '../src/install/release-key.js';
import {registerInstallRoutes} from '../src/install/routes.js';
import {INSTALL_TOKEN, InstallTokens} from '../src/install/tokens.js';
import {BinaryStore} from '../src/install/store.js';
import {checkBinary, nativeLinuxTarget, type Target} from '../src/install/targets.js';

const root = mkdtempSync(path.join(tmpdir(), 'doer-install-'));
after(() => rmSync(root, {recursive: true, force: true}));

/** A fake 64-bit program header for a target: enough for the header check, never run. */
function fakeProgram(target: Target, size = 4096): Buffer {
	const b = Buffer.alloc(size, 0x90);
	if (target.includes('linux')) {
		b.writeUInt32BE(0x7f454c46, 0);
		b[4] = 2;
		b[5] = 1;
		b.writeUInt16LE(target.startsWith('aarch64') ? 0xb7 : 0x3e, 18);
	} else {
		b.writeUInt32LE(0xfeedfacf, 0);
		b.writeUInt32LE(target.startsWith('aarch64') ? 0x0100000c : 0x01000007, 4);
	}
	return b;
}

test('the header check refuses another format or architecture', () => {
	assert.equal(checkBinary('aarch64-apple-darwin', fakeProgram('aarch64-apple-darwin')), undefined);
	assert.match(checkBinary('x86_64-apple-darwin', fakeProgram('aarch64-apple-darwin')) ?? '', /another architecture/);
	assert.match(checkBinary('aarch64-unknown-linux-musl', fakeProgram('aarch64-apple-darwin')) ?? '', /not a 64-bit little-endian ELF/);
	assert.match(checkBinary('aarch64-unknown-linux-musl', Buffer.from('#!/bin/sh\nrm -rf ~\n'.padEnd(80))) ?? '', /ELF/);
	assert.match(checkBinary('x86_64-unknown-linux-musl', Buffer.alloc(10)) ?? '', /too small/);
});

test('the store keeps hashes, refuses wrong files and notices a changed file', () => {
	const store = new BinaryStore(path.join(root, 'store'));
	const info = store.add('aarch64-apple-darwin', fakeProgram('aarch64-apple-darwin'), {version: '0.1.0', source: 'build'});
	assert.equal(store.read('aarch64-apple-darwin')?.length, 4096);
	assert.throws(() => store.add('x86_64-unknown-linux-musl', fakeProgram('aarch64-apple-darwin'), {version: '0.1.0', source: 'build'}), /ELF/);
	assert.deepEqual(store.list().map(b => b.target), ['aarch64-apple-darwin']);
	const file = path.join(root, 'store', 'bin', 'yenadoer-aarch64-apple-darwin');
	require_fs().writeFileSync(file, Buffer.concat([readFileSync(file), Buffer.from('x')]));
	assert.equal(store.read('aarch64-apple-darwin'), undefined, 'a file changed on disk is not served');
	assert.equal(info.sha256.length, 64);
});

test('a release is fetched only when its SHA256SUMS is signed and every file matches it', async () => {
	const prog = fakeProgram('x86_64-unknown-linux-musl');
	const sum = createHash('sha256').update(prog).digest('hex');
	const {privateKey, publicKey} = generateKeyPairSync('ed25519');
	const keys = [publicKey.export({format: 'der', type: 'spki'}).subarray(12).toString('base64')];
	const sums = Buffer.from(`${sum}  yenadoer-v0.1.0-x86_64-unknown-linux-musl\n${'0'.repeat(64)}  yenadoer-v0.1.0-x86_64-pc-windows-msvc.exe\n`);
	const files: Record<string, Buffer> = {
		SHA256SUMS: sums,
		'SHA256SUMS.sig': Buffer.from(`${sign(null, sums, privateKey).toString('base64')}\n`),
		'yenadoer-v0.1.0-x86_64-unknown-linux-musl': prog,
	};
	const fake = (overrides: Record<string, Buffer> = {}): Fetcher => async url => {
		const name = url.split('/').pop() as string;
		const body = overrides[name] ?? files[name];
		return {ok: body !== undefined, status: body ? 200 : 404, bytes: async () => body ?? Buffer.alloc(0)};
	};
	const store = new BinaryStore(path.join(root, 'rel'));
	assert.deepEqual((await fetchRelease(store, '0.1.0', fake(), keys)).map(b => b.target), ['x86_64-unknown-linux-musl']);
	await assert.rejects(fetchRelease(new BinaryStore(path.join(root, 'rel2')), '0.1.0', fake({'yenadoer-v0.1.0-x86_64-unknown-linux-musl': fakeProgram('aarch64-unknown-linux-musl')}), keys), /does not match SHA256SUMS/);
	const refused = (get: Fetcher, trusted: readonly string[], why: RegExp) => assert.rejects(fetchRelease(new BinaryStore(path.join(root, 'rel3')), '0.1.0', get, trusted), why);
	await refused(fake({SHA256SUMS: Buffer.concat([sums, Buffer.from('\n')])}), keys, /not signed with yena's release key/);
	await refused(fake({'SHA256SUMS.sig': Buffer.from('junk')}), keys, /not signed with yena's release key/);
	await refused(async url => (url.endsWith('.sig') ? {ok: false, status: 404, bytes: async () => Buffer.alloc(0)} : fake()(url)), keys, /v0\.1\.0 of yenadoer is not signed/);
	await refused(fake(), RELEASE_KEYS, /not signed with yena's release key/);
	await assert.rejects(fetchRelease(store, '9.9.9', async () => ({ok: false, status: 404, bytes: async () => Buffer.alloc(0)})), /no release v9.9.9/);
	await assert.rejects(fetchRelease(store, 'latest', fake()), /x\.y\.z/);
});

test('base URLs come only from a sane Host header', () => {
	assert.equal(baseFromRequest({host: '192.168.1.5:8090'}), 'http://192.168.1.5:8090');
	assert.equal(baseFromRequest({host: 'yena.example.com', 'x-forwarded-proto': 'https'}), 'https://yena.example.com');
	for (const bad of ["a'b", 'a b', 'a;rm', '$(id)', '', 'a/b']) assert.equal(baseFromRequest({host: bad}), undefined, bad);
	assert.equal(normalizeBase('http://127.0.0.1/'), 'http://127.0.0.1');
	assert.throws(() => normalizeBase("http://x'y"));
});

const TOKEN = 'AbCdEfGhIjKlMnOpQrStUv';

const sh = (command: string, env: Record<string, string>) =>
	new Promise<{code: number; out: string}>(resolve => {
		execFile('sh', ['-c', command], {env: {...process.env, ...env}, timeout: 30_000}, (err, stdout, stderr) => resolve({code: err ? ((err as {code?: number}).code ?? 1) : 0, out: stdout + stderr}));
	});

test('the one line installs the right program for this system, and a changed file installs nothing', async t => {
	const target = nativeLinuxTarget();
	if (process.platform !== 'linux' || !target) return t.skip('runs on Linux (the container)');
	const hasCurl = await sh('command -v curl', {});
	if (hasCurl.code !== 0) return t.skip('curl is not installed');
	const store = new BinaryStore(path.join(root, 'live'));
	store.add(target, fakeProgram(target), {version: '0.1.0', source: 'build'});
	let tamper = false;
	let server: Server | undefined;
	const base = await new Promise<string>(resolve => {
		server = createServer((req, res) => {
			const b = `http://${req.headers.host}`;
			if (req.url === `/doer/install.sh?t=${TOKEN}`) return res.end(installScript(b, store.list(), TOKEN));
			if (req.url === `/doer/bin/${target}?t=${TOKEN}`) return res.end(tamper ? Buffer.concat([store.read(target)!, Buffer.from('evil')]) : store.read(target));
			res.writeHead(404).end();
		}).listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
	});
	try {
		const home = mkdtempSync(path.join(root, 'home-'));
		const dir = path.join(home, 'bin');
		const cmd = installCommand(base, TOKEN, sha256(installScript(base, store.list(), TOKEN)));
		const env = {HOME: home, YENADOER_DIR: dir, YENADOER_INSTALL_AS_ROOT: '1'};
		const asRoot = await sh(cmd, {HOME: home, YENADOER_DIR: dir});
		if (process.getuid?.() === 0) assert.match(asRoot.out, /not root/, 'refuses root by default');
		const ok = await sh(cmd, env);
		assert.equal(ok.code, 0, ok.out);
		assert.match(ok.out, new RegExp(`Installed .*yenadoer \\(${target}\\)`));
		assert.match(ok.out, /yenadoer pair ws:\/\/127\.0\.0\.1:\d+/);
		assert.deepEqual(readFileSync(path.join(dir, 'yenadoer')), store.read(target));
		rmSync(path.join(dir, 'yenadoer'));
		tamper = true;
		const bad = await sh(cmd, env);
		assert.match(bad.out, /does not match its SHA-256/);
		assert.ok(!existsSync(path.join(dir, 'yenadoer')), 'nothing installed');
		const wrongScript = await sh(installCommand(base, TOKEN, '0'.repeat(64)), env);
		assert.match(wrongScript.out, /install failed/);
		assert.ok(!existsSync(path.join(dir, 'yenadoer')), 'a script that does not match is never run');
	} finally {
		server?.close();
	}
});

import {createRequire} from 'node:module';
const require_fs = () => createRequire(import.meta.url)('node:fs') as typeof import('node:fs');

import {DownloadLimiter, DOWNLOAD_LIMITS} from '../src/install/limits.js';

test('downloads are capped per IP and per hour for everyone, with a retry time', () => {
	let now = 0;
	const l = new DownloadLimiter(() => now);
	for (let i = 0; i < DOWNLOAD_LIMITS.binariesPerIp; i++) assert.ok(l.admit('1.1.1.1', 'binary', 1000).ok);
	const refused = l.admit('1.1.1.1', 'binary', 1000);
	assert.ok(!refused.ok && refused.retryAfter > 0 && refused.retryAfter <= 600);
	assert.ok(l.admit('1.1.1.1', 'script').ok, 'scripts have their own cap');
	assert.ok(l.admit('2.2.2.2', 'binary', 1000).ok, 'another IP is not blocked');
	now += DOWNLOAD_LIMITS.windowMs;
	assert.ok(l.admit('1.1.1.1', 'binary', 1000).ok, 'the window slides');
	const g = new DownloadLimiter(() => now);
	for (let i = 0; i < DOWNLOAD_LIMITS.binariesPerHour; i++) assert.ok(g.admit(`10.0.${i >> 8}.${i & 255}`, 'binary', 10).ok);
	assert.ok(!g.admit('9.9.9.9', 'binary', 10).ok, 'the hourly cap holds for everyone');
	const big = new DownloadLimiter(() => now);
	assert.ok(big.admit('a', 'binary', DOWNLOAD_LIMITS.bytesPerHour - 10).ok);
	assert.ok(!big.admit('b', 'binary', 100).ok, 'the byte cap holds');
});

test('install tokens: an hour, a few uses of each kind, nothing without one', () => {
	let now = 0;
	const tokens = new InstallTokens(() => now);
	const t = tokens.issue();
	assert.match(t, /^[A-Za-z0-9_-]{22}$/);
	for (let i = 0; i < INSTALL_TOKEN.scripts; i++) assert.ok(tokens.use(t, 'script'));
	assert.equal(tokens.use(t, 'script'), false, 'used up');
	assert.ok(tokens.use(t, 'binary'), 'binaries have their own count');
	for (const bad of [undefined, '', 'x', `${t}x`, 'AbCdEfGhIjKlMnOpQrStUv']) assert.equal(tokens.use(bad, 'binary'), false, String(bad));
	now += INSTALL_TOKEN.ttlMs;
	assert.equal(tokens.use(t, 'binary'), false, 'expired');
});

test('the public install routes are not there without a token', async () => {
	const store = new BinaryStore(path.join(root, 'routes'));
	store.add('x86_64-unknown-linux-musl', fakeProgram('x86_64-unknown-linux-musl'), {version: '0.1.0', source: 'build'});
	const tokens = new InstallTokens();
	const routes = new Map<string, {handle: (req: never) => unknown}>();
	registerInstallRoutes(store, {error() {}, warn() {}, info() {}, debug() {}, child() { return this; }, addRedactor() {}} as never, tokens, undefined, r => routes.set(r.endpoint, r as never));
	const call = async (segments: string[], query: Record<string, string>) => {
		const [, endpoint, ...rest] = segments;
		const route = routes.get(endpoint!)!;
		return (await route.handle({method: 'GET', module: 'doer', endpoint, rest, query, headers: {host: 'yena.example.com', 'x-forwarded-proto': 'https'}, body: new Uint8Array(0), remote: '1.2.3.4'} as never)) as {status: number; body?: unknown};
	};
	assert.equal((await call(['doer', 'install.sh'], {})).status, 404);
	assert.equal((await call(['doer', 'bin', 'x86_64-unknown-linux-musl'], {t: 'AbCdEfGhIjKlMnOpQrStUv'})).status, 404);
	const t = tokens.issue();
	const script = await call(['doer', 'install.sh'], {t});
	assert.equal(script.status, 200);
	assert.equal(script.body, installScript('https://yena.example.com', store.list(), t), 'the hash the console printed matches');
	assert.match(String(script.body), new RegExp(`token='${t}'`));
	assert.equal((await call(['doer', 'bin', 'x86_64-unknown-linux-musl'], {t})).status, 200);
	assert.equal((await call(['doer', 'bin', 'nope'], {t})).status, 404, 'a wrong target spends nothing');
});
