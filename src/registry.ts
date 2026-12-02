import type {EventBus, Logger} from '../../../src/api.js';
import type {Accounts} from './accounts.js';
import {reportActivity} from './deps/core.js';
import type {Authenticated} from './handshake.js';
import {noopLog} from './log.js';
import {DoerError, DoerSession} from './session.js';
import type {MetaStore} from './store.js';
import type {WsConnection} from './ws/socket.js';

export type ServerState = 'stopped' | 'starting' | 'busy' | 'running' | 'failed';
export type ServerStatus = {state: ServerState; port?: number; error?: string};

type Runtime = {accounts: Accounts; store: MetaStore; log: Logger; version: string; events?: EventBus};

let runtime: Runtime | undefined;
let server: ServerStatus = {state: 'stopped'};
const sessions = new Map<string, DoerSession>();
let recheck: NodeJS.Timeout | undefined;
const RECHECK_MS = 30_000;

export function configure(rt: Runtime): void {
	runtime = rt;
}

export const runtimeOf = (): Runtime | undefined => runtime;
export const setServerStatus = (s: ServerStatus): void => void (server = s);
export const serverStatus = (): ServerStatus => server;
export const liveSessions = (): ReadonlyMap<string, DoerSession> => sessions;

/** Closes sessions whose doer account was removed or disabled. */
export async function recheckAccounts(): Promise<void> {
	if (!runtime || sessions.size === 0) return;
	const list = await runtime.accounts.doers(true).catch(() => undefined);
	if (!list) return;
	for (const [name, s] of sessions) {
		const a = list.find(x => x.name === name);
		if (!a || a.disabled || !a.hasPeer) s.close(4001, 'the account is gone or disabled');
	}
}

export async function admit(auth: Authenticated, ws: WsConnection): Promise<void> {
	const rt = runtime;
	if (!rt) return ws.close(1011);
	const log = rt.log ?? noopLog;
	const s = new DoerSession(auth, ws, log);
	const hello = await s.start(rt.version);
	if (!hello) return;
	const now = new Date().toISOString();
	rt.store.update(s.name, {lastSeen: now, version: hello.doer, platform: hello.platform, arch: hello.arch});
	if (auth.mode === 'pair') {
		log.info('doer paired', {doer: s.name});
		reportActivity(rt.events, {source: 'doer', id: `doer:${s.name}`, label: `doer ${s.name} paired`, ...(auth.fingerprint && {detail: auth.fingerprint}), state: 'ok'});
		return;
	}
	sessions.get(s.name)?.close(4000, 'replaced');
	sessions.set(s.name, s);
	log.info('doer connected', {doer: s.name, version: hello.doer, platform: hello.platform});
	s.onClose(() => {
		if (sessions.get(s.name) === s) sessions.delete(s.name);
		rt.store.update(s.name, {lastSeen: new Date().toISOString()});
		log.info('doer disconnected', {doer: s.name});
	});
	recheck ??= setInterval(() => void recheckAccounts(), RECHECK_MS);
	recheck.unref();
	void s
		.call('status', {})
		.then(r => {
			const d = r.data as {bash?: string; folders?: {name: string; net: boolean; confirm: boolean}[]};
			rt.store.update(s.name, {...(typeof d.bash === 'string' && {bash: d.bash}), ...(Array.isArray(d.folders) && {folders: d.folders})});
		})
		.catch(() => {});
}

/** The live session of a doer whose account is still enabled; otherwise a DoerError the user can act on. */
export async function sessionOf(name: string): Promise<DoerSession> {
	if (!runtime) throw new DoerError('not-running', 'the doer server is not running in this process; it runs while the yena app is open');
	const a = (await runtime.accounts.doers()).find(x => x.name === name);
	if (!a) throw new DoerError('not_found', `there is no doer account "${name}"; add one: account add ${name} --kind doer`);
	const s = sessions.get(name);
	if (a.disabled) {
		s?.close(4001, 'disabled');
		throw new DoerError('denied', `the doer account "${name}" is disabled`);
	}
	if (!s || s.closed) throw new DoerError('disconnected', `${name} is not connected; start yena-doer run on that machine`);
	return s;
}

export function closeAll(): void {
	for (const s of sessions.values()) s.close(1001);
	sessions.clear();
	if (recheck) clearInterval(recheck);
	recheck = undefined;
}
