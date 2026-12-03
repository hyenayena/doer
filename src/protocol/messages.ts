/** Strict readers of what a doer sends; anything off shape is a protocol error. */

export const ERROR_CODES = ['invalid', 'unknown_op', 'not_found', 'denied', 'refused', 'exists', 'too_large', 'busy', 'unavailable', 'blocked', 'cancelled', 'failed', 'protocol'] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export type FromDoer =
	| {t: 'hello'; doer: string; proto: number; platform: 'macos' | 'linux' | 'windows'; arch: 'aarch64' | 'x86_64'}
	| {t: 'event'; id: string; kind: 'output'; stream: 'stdout' | 'stderr'; data: string}
	| {t: 'event'; id: string; kind: 'ask'; data: string}
	| {t: 'data'; id: string; seq: number; b64: string}
	| {t: 'result'; id: string; data: Record<string, unknown>}
	| {t: 'error'; id: string; code: ErrorCode; message: string}
	| {t: 'rekey'};

export const ID = /^[A-Za-z0-9-]{1,32}$/;
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (o: Record<string, unknown>, keys: string[]): boolean => Object.keys(o).every(k => keys.includes(k)) && keys.every(k => k in o);
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const id = (v: unknown): v is string => typeof v === 'string' && ID.test(v);

export function readFromDoer(text: string): FromDoer | undefined {
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (!isObj(v)) return undefined;
	switch (v['t']) {
		case 'hello':
			return keysAre(v, ['t', 'doer', 'proto', 'platform', 'arch']) &&
				str(v['doer'], 32) &&
				v['proto'] === 1 &&
				['macos', 'linux', 'windows'].includes(v['platform'] as string) &&
				['aarch64', 'x86_64'].includes(v['arch'] as string)
				? (v as FromDoer)
				: undefined;
		case 'event':
			if (!id(v['id'])) return undefined;
			if (v['kind'] === 'output') return keysAre(v, ['t', 'id', 'kind', 'stream', 'data']) && (v['stream'] === 'stdout' || v['stream'] === 'stderr') && str(v['data'], 64 * 1024) ? (v as FromDoer) : undefined;
			if (v['kind'] === 'ask') return keysAre(v, ['t', 'id', 'kind', 'data']) && str(v['data'], 1000) && v['data'] !== '' ? (v as FromDoer) : undefined;
			return undefined;
		case 'data':
			return keysAre(v, ['t', 'id', 'seq', 'b64']) && id(v['id']) && Number.isSafeInteger(v['seq']) && (v['seq'] as number) >= 0 && str(v['b64'], 64 * 1024) && B64.test(v['b64'] as string) ? (v as FromDoer) : undefined;
		case 'result':
			return keysAre(v, ['t', 'id', 'data']) && id(v['id']) && isObj(v['data']) ? (v as FromDoer) : undefined;
		case 'error':
			return keysAre(v, ['t', 'id', 'code', 'message']) && id(v['id']) && (ERROR_CODES as readonly string[]).includes(v['code'] as string) && str(v['message'], 4000) ? (v as FromDoer) : undefined;
		case 'rekey':
			return keysAre(v, ['t']) ? {t: 'rekey'} : undefined;
		default:
			return undefined;
	}
}
