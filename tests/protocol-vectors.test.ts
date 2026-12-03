import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {codeExpiry, normalizeUrl, parseCode} from '../src/protocol/code.js';
import {fingerprint, words} from '../src/protocol/fingerprint.js';
import {parseHello, prologue} from '../src/protocol/hello.js';
import {readFromDoer} from '../src/protocol/messages.js';
import {scanText, StreamScanner} from '../src/protocol/scan.js';

const v = JSON.parse(readFileSync(new URL('../protocol/vectors.json', import.meta.url), 'utf8'));
const hex = (s: string) => Buffer.from(s, 'hex');

test('pairing codes from the Rust side parse to the same fields; bad ones are refused', () => {
	for (const c of v.code.valid) {
		const p = parseCode(c.code);
		assert.equal(p.doerPub.toString('hex'), c.doerPub);
		assert.equal(p.psk.toString('hex'), c.psk);
		assert.equal(p.id.toString('hex'), c.id);
		assert.equal(p.expires, c.expires);
		assert.equal(p.host, c.host);
		assert.deepEqual(parseCode(c.code.toLowerCase().replace('yd1-', 'YD1-').replaceAll('-', ' ').replace('YD1 ', 'YD1-')), p);
	}
	for (const c of v.code.invalid) assert.throws(() => parseCode(c.code), c.reason);
	const p = parseCode(v.code.valid[0].code);
	assert.equal(codeExpiry(p, p.expires - 600), 'ok');
	assert.equal(codeExpiry(p, p.expires + 60), 'ok', 'two minutes of skew');
	assert.equal(codeExpiry(p, p.expires + 180), 'expired');
	assert.equal(codeExpiry(p, p.expires - 7 * 24 * 3600), 'ok', 'a code may live up to seven days');
	assert.equal(codeExpiry(p, p.expires - 7 * 24 * 3600 - 120), 'too-far');
	assert.equal(normalizeUrl('ws://H:80'), 'ws://h:80/doer');
	assert.throws(() => normalizeUrl('http://h'));
});

test('fingerprints and hellos match the Rust side', () => {
	assert.equal(words().length, 256);
	for (const f of v.fingerprint) assert.equal(fingerprint(hex(f.yenaPub), hex(f.doerPub)), f.words);
	for (const h of v.hello) {
		const parsed = parseHello(hex(h.bytes));
		assert.equal(parsed?.mode, h.mode);
		assert.equal(prologue(hex(h.bytes)).toString('hex'), h.prologue);
		if (parsed?.mode === 'pair') assert.equal(parsed.id.toString('hex'), h.id);
	}
	for (const bad of ['', '59444f', '59444f3103', '59444f3101aa', 'ffffffff02']) assert.equal(parseHello(hex(bad)), undefined, bad);
});

test('the scanner agrees with the Rust side, also across chunks', () => {
	for (const h of v.scanner.hits) {
		const [a, b] = h.parts as [string, string];
		assert.equal(scanText(`x ${a}${b} y`), h.pattern, h.pattern);
		const s = new StreamScanner();
		assert.equal(s.scan('k', Buffer.from(a)), undefined, `${h.pattern}: first half`);
		assert.equal(s.scan('k', Buffer.from(b)), h.pattern, `${h.pattern}: split`);
	}
	for (const m of v.scanner.misses) assert.equal(scanText(m), undefined, m);
});

test('messages from a doer are read strictly', () => {
	assert.deepEqual(readFromDoer('{"t":"rekey"}'), {t: 'rekey'});
	assert.equal(readFromDoer('{"t":"hello","doer":"0.1.0","proto":1,"platform":"macos","arch":"aarch64"}')?.t, 'hello');
	for (const bad of ['{"t":"rekey","x":1}', '{"t":"hello","doer":"0.1.0","proto":2,"platform":"macos","arch":"aarch64"}', '{"t":"result","id":"a b","data":{}}', '{"t":"error","id":"c","code":"nope","message":""}', '{"t":"call","id":"c","op":"x","args":{}}', '[]', 'nope']) {
		assert.equal(readFromDoer(bad), undefined, bad);
	}
});
