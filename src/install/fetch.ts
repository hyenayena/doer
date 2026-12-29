import {createHash} from 'node:crypto';
import {RELEASE_KEYS, verifyRelease} from './release-key.js';
import {BINARY_MAX, type BinaryInfo, type BinaryStore} from './store.js';
import {isTarget, TARGETS} from './targets.js';

/** yenadoer lives in its own repository; its releases carry the programs, their SHA256SUMS and its signature. */
export const YENADOER_REPO = 'https://github.com/hyenayena/yenadoer';
export const RELEASES = `${YENADOER_REPO}/releases/download`;
/** The yenadoer release this module speaks with (protocol v1): what "doer binaries fetch" takes by default. */
export const YENADOER_VERSION = '0.4.0';
const TIMEOUT_MS = 120_000;

export type Fetcher = (url: string) => Promise<{ok: boolean; status: number; bytes(): Promise<Buffer>}>;

export const httpFetch: Fetcher = async url => {
	const r = await fetch(url, {redirect: 'follow', signal: AbortSignal.timeout(TIMEOUT_MS)});
	return {
		ok: r.ok,
		status: r.status,
		bytes: async () => {
			const len = Number(r.headers.get('content-length') ?? 0);
			if (len > BINARY_MAX) throw new Error('the download is too large');
			const b = Buffer.from(await r.arrayBuffer());
			if (b.length > BINARY_MAX) throw new Error('the download is too large');
			return b;
		},
	};
};

/** Downloads a release's binaries into the store, each checked against the release's signed SHA256SUMS and its file header. */
export async function fetchRelease(store: BinaryStore, version: string, get: Fetcher = httpFetch, keys: readonly string[] = RELEASE_KEYS): Promise<BinaryInfo[]> {
	if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('A version is x.y.z');
	const tag = `v${version}`;
	const sums = await get(`${RELEASES}/${tag}/SHA256SUMS`);
	if (!sums.ok) throw new Error(sums.status === 404 ? `There is no release ${tag} of yenadoer yet (tag it in the doer repository; its CI builds the release)` : `SHA256SUMS: HTTP ${sums.status}`);
	const sig = await get(`${RELEASES}/${tag}/SHA256SUMS.sig`);
	if (!sig.ok) throw new Error(sig.status === 404 ? `The release ${tag} of yenadoer is not signed; nothing was taken` : `SHA256SUMS.sig: HTTP ${sig.status}`);
	const list = await sums.bytes();
	verifyRelease(list, (await sig.bytes()).toString('utf8'), keys);
	const wanted = new Map<string, string>();
	for (const line of list.toString('utf8').split('\n')) {
		const m = /^([0-9a-f]{64}) [ *]yenadoer-(v\d+\.\d+\.\d+)-([a-z0-9_-]+)$/.exec(line.trim());
		if (m && m[2] === tag && isTarget(m[3])) wanted.set(m[3] as string, m[1] as string);
	}
	if (wanted.size === 0) throw new Error(`The ${tag} release lists no yenadoer for ${TARGETS.join(', ')}`);
	const added: BinaryInfo[] = [];
	for (const [target, sum] of wanted) {
		const r = await get(`${RELEASES}/${tag}/yenadoer-${tag}-${target}`);
		if (!r.ok) throw new Error(`${target}: HTTP ${r.status}`);
		const bytes = await r.bytes();
		if (createHash('sha256').update(bytes).digest('hex') !== sum) throw new Error(`${target}: the download does not match SHA256SUMS`);
		added.push(store.add(target as BinaryInfo['target'], bytes, {version, source: 'release'}));
	}
	return added;
}
