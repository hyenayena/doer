import {createHash} from 'node:crypto';
import {createServer, type IncomingMessage, type Server} from 'node:http';
import type {Duplex} from 'node:stream';
import {DOER_PATH} from '../config.js';
import {LIMITS} from '../limits.js';
import {normalizeIp, type RateGate} from './rate.js';
import {WsConnection} from './socket.js';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

function refuse(socket: Duplex, status: number, text: string): void {
	socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
	setTimeout(() => socket.destroy(), 1000).unref();
}

export type UpgradeOutcome = {ok: true} | {ok: false; status: number};

/** The checks of an upgrade request, apart from the rate gate. */
export function checkUpgrade(req: IncomingMessage): UpgradeOutcome {
	const h = req.headers;
	if (req.method !== 'GET' || req.url !== DOER_PATH) return {ok: false, status: 404};
	if (h.origin !== undefined) return {ok: false, status: 403};
	const key = h['sec-websocket-key'];
	const valid =
		(h.upgrade ?? '').toLowerCase() === 'websocket' &&
		(h.connection ?? '').toLowerCase().split(',').map(s => s.trim()).includes('upgrade') &&
		h['sec-websocket-version'] === '13' &&
		typeof key === 'string' &&
		/^[A-Za-z0-9+/]{22}==$/.test(key);
	return valid ? {ok: true} : {ok: false, status: 400};
}

export function createDoerServer(gate: RateGate, onSocket: (ws: WsConnection, ip: string) => void): Server {
	const server = createServer({maxHeaderSize: 8192, headersTimeout: 5000, requestTimeout: 5000}, (_req, res) => {
		res.writeHead(404, {'Content-Type': 'text/plain', Connection: 'close'});
		res.end('Not found');
	});
	server.maxConnections = LIMITS.sockets;
	server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
		const ip = normalizeIp(req.socket.remoteAddress);
		const check = checkUpgrade(req);
		if (!check.ok) return refuse(socket, check.status, check.status === 403 ? 'Forbidden' : check.status === 404 ? 'Not Found' : 'Bad Request');
		if (!gate.admit(ip)) return refuse(socket, 429, 'Too Many Requests');
		const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${GUID}`).digest('base64');
		socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
		onSocket(new WsConnection(socket, ip, head), ip);
	});
	return server;
}
