import {createHash} from 'node:crypto';
import {LIMITS} from '../limits.js';

export const PREFIX = 'YD1-';
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const DOMAIN = Buffer.from('yena-doer code v1\0', 'binary');
const HOST_MAX = 200;
const DEFAULT_PATH = '/doer';

export type Pairing = {doerPub: Buffer; psk: Buffer; id: Buffer; expires: number; host: string};

const checksum = (payload: Uint8Array): Buffer => createHash('sha256').update(DOMAIN).update(payload).digest().subarray(0, 4);

export function base32Decode(text: string): Buffer {
	let acc = 0;
	let bits = 0;
	const out: number[] = [];
	for (const raw of text) {
		const c = raw.toUpperCase().replace('O', '0').replace(/[IL]/, '1');
		const v = ALPHABET.indexOf(c);
		if (v < 0) throw new Error('a character that is not in the code alphabet');
		acc = (acc << 5) | v;
		bits += 5;
		if (bits >= 8) {
			bits -= 8;
			out.push((acc >> bits) & 0xff);
		}
		acc &= (1 << bits) - 1;
	}
	if (acc !== 0) throw new Error('stray bits at the end');
	return Buffer.from(out);
}

export function normalizeUrl(url: string): string {
	const t = url.trim();
	const at = t.indexOf('://');
	if (at < 0) throw new Error('the URL needs ws:// or wss://');
	const scheme = t.slice(0, at).toLowerCase();
	const rest = t.slice(at + 3);
	if (scheme !== 'ws' && scheme !== 'wss') throw new Error('the URL needs ws:// or wss://');
	if (/[?#@\\\s]/.test(rest) || [...rest].some(c => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)) throw new Error('the URL may not hold a query, fragment, user name, backslash or spaces');
	const slash = rest.indexOf('/');
	const authority = slash < 0 ? rest : rest.slice(0, slash);
	const path = slash < 0 ? '' : rest.slice(slash);
	if (authority === '' || authority.startsWith(':')) throw new Error('the URL needs a host');
	const out = `${scheme}://${authority.toLowerCase()}${path === '' || path === '/' ? DEFAULT_PATH : path}`;
	if (Buffer.byteLength(out) > HOST_MAX) throw new Error(`the URL is longer than ${HOST_MAX} bytes`);
	return out;
}

/** Parses a pasted code (format of protocol/README.md); throws with a short reason. */
export function parseCode(code: string): Pairing {
	const t = code.trim();
	if (t.slice(0, PREFIX.length).toUpperCase() !== PREFIX) throw new Error('not a yena-doer pairing code (YD1-…)');
	const bytes = base32Decode(t.slice(PREFIX.length).replace(/[- ]/g, ''));
	if (bytes.length < 83) throw new Error('the code is too short');
	const payload = bytes.subarray(0, bytes.length - 4);
	if (!checksum(payload).equals(bytes.subarray(bytes.length - 4))) throw new Error('the checksum does not match (a typo?)');
	if (payload[0] !== 1) throw new Error('an unknown code version');
	const hostLen = payload[77] as number;
	if (payload.length !== 78 + hostLen || hostLen === 0 || hostLen > HOST_MAX) throw new Error('a malformed code');
	const host = payload.subarray(78).toString('utf8');
	let normal: string | undefined;
	try {
		normal = normalizeUrl(host);
	} catch {
		normal = undefined;
	}
	if (normal !== host) throw new Error('the code names a host that is not a ws:// or wss:// URL');
	return {doerPub: Buffer.from(payload.subarray(1, 33)), psk: Buffer.from(payload.subarray(33, 65)), id: Buffer.from(payload.subarray(65, 73)), expires: payload.readUInt32BE(73), host};
}

/** A code is usable from 2 minutes before its expiry (clock skew) and at most 11 minutes ahead. */
export function codeExpiry(p: Pairing, nowSecs: number): 'ok' | 'expired' | 'too-far' {
	if (p.expires + LIMITS.codeSkewSecs < nowSecs) return 'expired';
	if (p.expires > nowSecs + LIMITS.codeAheadSecs) return 'too-far';
	return 'ok';
}
