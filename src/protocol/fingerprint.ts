import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const DOMAIN = Buffer.from('yena-doer fingerprint v1\0', 'binary');
let cached: string[] | undefined;

export function words(): string[] {
	cached ??= readFileSync(new URL('../../protocol/words.txt', import.meta.url), 'utf8').split('\n').filter(w => w !== '');
	if (cached.length !== 256 || new Set(cached).size !== 256) throw new Error('protocol/words.txt is damaged');
	return cached;
}

export function fingerprint(yenaPub: Uint8Array, doerPub: Uint8Array): string {
	const d = createHash('sha256').update(DOMAIN).update(yenaPub).update(doerPub).digest();
	const list = words();
	return [...d.subarray(0, 6)].map(b => list[b]).join(' ');
}
