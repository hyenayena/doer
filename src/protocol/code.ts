import {pairingCodes, type Pairing} from '../deps/host.js';
import {LIMITS} from '../limits.js';

/** yenadoer's pairing codes (protocol/README.md); `pub` is the doer's key, `url` where it reaches yena. */
export const doerCodes = pairingCodes({prefix: 'YD1-', domain: 'yenadoer code v1\0', path: '/doer', name: 'yenadoer'});

/** A code is usable from 2 minutes before its expiry (clock skew) and at most `codeAheadSecs` ahead. */
export function codeExpiry(p: Pairing, nowSecs: number): 'ok' | 'expired' | 'too-far' {
	if (p.expires + LIMITS.codeSkewSecs < nowSecs) return 'expired';
	if (p.expires > nowSecs + LIMITS.codeAheadSecs) return 'too-far';
	return 'ok';
}
