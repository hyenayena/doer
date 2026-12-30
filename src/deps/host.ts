/** The host's shared code: encryption, WebSockets, pairing codes, secret patterns, files. */
export {
	fingerprint,
	generateKeyPair,
	HandshakeState,
	Inbox,
	noopLog,
	pairingCodes,
	protocolName,
	publicOf,
	RateGate,
	scanText,
	StreamScanner,
	Transport,
	upgradeHandler,
	writeFileAtomicSync,
	type Pairing,
	type WsConnection,
} from '../../../../src/kit.js';
