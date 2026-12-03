import {createHash} from 'node:crypto';
import {LIMITS} from './limits.js';
import {sessionOf} from './registry.js';
import {DoerError, type CallEvent} from './session.js';

/** Answers the doer's questions for this call; without it every answer is no. */
export type Ask = (question: string) => Promise<boolean>;
import type {Target} from './target.js';

export type Entry = {name: string; type: 'file' | 'dir' | 'link' | 'other'; size: number; mtime: number};

export async function doerList(t: Target, o: {ask?: Ask} = {}): Promise<{entries: Entry[]; truncated: boolean}> {
	const r = await (await sessionOf(t.doer)).call('list', {folder: t.folder, path: t.path}, {...(o.ask && {ask: o.ask})});
	return {entries: (r.data['entries'] as Entry[]) ?? [], truncated: r.data['truncated'] === true};
}

export async function doerRead(t: Target, opts: {offset?: number; length?: number; ask?: Ask} = {}): Promise<{bytes: Buffer; size: number; eof: boolean}> {
	const r = await (await sessionOf(t.doer)).call('read', {folder: t.folder, path: t.path, ...(opts.offset !== undefined && {offset: opts.offset}), ...(opts.length !== undefined && {length: opts.length})}, {...(opts.ask && {ask: opts.ask})});
	if (createHash('sha256').update(r.bytes).digest('hex') !== r.data['sha256']) throw new DoerError('failed', 'the file changed on the way (sha256 mismatch)');
	return {bytes: r.bytes, size: Number(r.data['size'] ?? r.bytes.length), eof: r.data['eof'] === true};
}

export async function doerWrite(t: Target, body: Buffer, mode: 'create' | 'replace' | 'any', o: {ask?: Ask} = {}): Promise<{size: number; created: boolean}> {
	if (body.length > LIMITS.writeMax) throw new DoerError('too_large', 'at most 4 MiB per write');
	const sha256 = createHash('sha256').update(body).digest('hex');
	const r = await (await sessionOf(t.doer)).call('write', {folder: t.folder, path: t.path, size: body.length, sha256, mode}, {upload: body, ...(o.ask && {ask: o.ask})});
	return {size: Number(r.data['size'] ?? body.length), created: r.data['created'] === true};
}

export type BashResult = {exit: number | null; signal: string | null; timedOut: boolean; ms: number; bytes: number; truncated: boolean; autorun?: {changed: string[]; reverted: boolean}};

export async function doerBash(t: Target, command: string, o: {timeout?: number; autorun?: boolean; signal?: AbortSignal; onEvent?: (e: CallEvent) => void; ask?: Ask} = {}): Promise<BashResult> {
	const args = {folder: t.folder, command, ...(o.timeout !== undefined && {timeout: o.timeout}), ...(o.autorun && {autorun: true})};
	const r = await (await sessionOf(t.doer)).call('bash', args, {...(o.signal && {signal: o.signal}), ...(o.onEvent && {onEvent: o.onEvent}), ...(o.ask && {ask: o.ask})});
	return r.data as unknown as BashResult;
}

export async function doerStatus(name: string): Promise<Record<string, unknown>> {
	return (await (await sessionOf(name)).call('status', {})).data;
}
