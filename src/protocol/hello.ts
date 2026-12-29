import {protocolName} from '../deps/host.js';

export const PAIR_PROTOCOL = protocolName('XXpsk3', 'ChaChaPoly');
export const CONNECT_PROTOCOL = protocolName('IK', 'ChaChaPoly');
export const MAGIC = Buffer.from('YDO1', 'ascii');
export const PROLOGUE_PREFIX = Buffer.from('yenadoer/1\n', 'ascii');
export const MODE_PAIR = 1;
export const MODE_CONNECT = 2;

export type Hello = {mode: 'pair'; id: Buffer; bytes: Buffer} | {mode: 'connect'; bytes: Buffer};

export function parseHello(b: Uint8Array): Hello | undefined {
	const bytes = Buffer.from(b);
	if (bytes.length < 5 || !bytes.subarray(0, 4).equals(MAGIC)) return undefined;
	if (bytes[4] === MODE_PAIR && bytes.length === 13) return {mode: 'pair', id: bytes.subarray(5), bytes};
	if (bytes[4] === MODE_CONNECT && bytes.length === 5) return {mode: 'connect', bytes};
	return undefined;
}

export const prologue = (hello: Uint8Array): Buffer => Buffer.concat([PROLOGUE_PREFIX, hello]);
