import type {Logger} from '../../../../src/api.js';
import type {WebRequest, WebResponse} from '../deps/web.js';
import {registerRoute} from '../deps/web.js';
import {baseFromRequest, installScript} from './script.js';
import type {BinaryStore} from './store.js';
import {isTarget} from './targets.js';
import {DownloadLimiter, type Verdict} from './limits.js';

const tooMany = (v: Extract<Verdict, {ok: false}>): WebResponse => ({status: 429, body: 'Too many downloads; try again later', headers: {'Retry-After': String(v.retryAfter)}});

/**
 * Public GET routes (no page sign-in, the files are public anyway): /doer/install.sh and /doer/bin/<target>.
 * Integrity comes from the hashes: the console prints the script's, and the script carries every binary's.
 */
export function registerInstallRoutes(store: BinaryStore, log: Logger, limiter: DownloadLimiter = new DownloadLimiter()): void {
	registerRoute({
		module: 'doer',
		endpoint: 'install.sh',
		methods: ['GET'],
		public: true,
		handle: (req: WebRequest): WebResponse => {
			const base = baseFromRequest(req.headers);
			if (!base) return {status: 400, body: 'Bad Host header'};
			const v = limiter.admit(req.remote ?? 'unknown', 'script');
			if (!v.ok) {
				log.info('doer download limited', {kind: 'script'});
				return tooMany(v);
			}
			log.info('doer installer served');
			return {status: 200, type: 'text/x-shellscript; charset=utf-8', body: installScript(base, store.list())};
		},
	});
	registerRoute({
		module: 'doer',
		endpoint: 'bin',
		methods: ['GET'],
		prefix: true,
		public: true,
		handle: (req: WebRequest): WebResponse => {
			const target = req.rest[0];
			if (req.rest.length !== 1 || !isTarget(target)) return {status: 404, body: 'Not found'};
			const bytes = store.read(target);
			if (!bytes) return {status: 404, body: 'yena has no yena-doer for this system yet'};
			const v = limiter.admit(req.remote ?? 'unknown', 'binary', bytes.length);
			if (!v.ok) {
				log.info('doer download limited', {kind: 'binary', target});
				return tooMany(v);
			}
			log.info('doer binary served', {target});
			return {status: 200, type: 'application/octet-stream', body: bytes, headers: {'Content-Disposition': 'attachment; filename="yena-doer"'}};
		},
	});
}
