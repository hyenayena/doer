import type {Server} from 'node:http';
import type {Logger} from '../../../src/api.js';
import type {Accounts} from './accounts.js';
import {handshake} from './handshake.js';
import {admit, closeAll, serverStatus, setServerStatus, type ServerStatus} from './registry.js';
import {createDoerServer} from './ws/http.js';
import {RateGate} from './ws/rate.js';

export type ServerControl = {start(): void; stop(): void; status(): ServerStatus};

const RETRY_MS = 30_000;

export function createServerControl(o: {port: number; bind: string; accounts: Accounts; log: Logger; retryMs?: number}): ServerControl {
	let server: Server | undefined;
	let timer: NodeJS.Timeout | undefined;
	let warned = false;
	const gate = new RateGate();
	const listen = (): void => {
		setServerStatus({state: 'starting', port: o.port});
		const s = createDoerServer(gate, (ws, _ip) => {
			void handshake(ws, o.accounts, gate, o.log).then(auth => (auth ? admit(auth, ws) : undefined));
		});
		server = s;
		s.once('error', (err: NodeJS.ErrnoException) => {
			server = undefined;
			if (err.code === 'EADDRINUSE') {
				setServerStatus({state: 'busy', port: o.port});
				if (!warned) o.log.warn('doer port busy', {port: o.port});
				warned = true;
				timer = setTimeout(listen, o.retryMs ?? RETRY_MS);
				timer.unref();
			} else {
				setServerStatus({state: 'failed', port: o.port, error: err.code ?? 'error'});
				o.log.warn('doer server failed', {code: err.code});
			}
		});
		s.listen(o.port, o.bind, () => {
			setServerStatus({state: 'running', port: o.port});
			o.log.info('doer server listening', {port: o.port});
		});
	};
	return {
		start() {
			if (server || timer || serverStatus().state === 'running') return;
			listen();
		},
		stop() {
			if (timer) clearTimeout(timer);
			timer = undefined;
			closeAll();
			server?.close();
			server = undefined;
			setServerStatus({state: 'stopped'});
		},
		status: serverStatus,
	};
}
