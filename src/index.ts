import type {ModulePlugin} from '../../../src/api.js';
import {Accounts} from './accounts.js';
import {createDoerCommand} from './commands.js';
import {DOER_PATH} from './config.js';
import {handshake} from './handshake.js';
import {noopLog} from './log.js';
import {admit, closeAll, configure} from './registry.js';
import {MetaStore} from './store.js';
import {upgradeHandler} from './ws/http.js';
import {registerInstallRoutes} from './install/routes.js';
import {BinaryStore} from './install/store.js';
import {InstallTokens} from './install/tokens.js';
import {RateGate} from './ws/rate.js';

const VERSION = '0.3.0';

const plugin: ModulePlugin = host => {
	const log = (host.log ?? noopLog).child('doer');
	if (!host.server) throw new Error('doer 0.8 needs a host with its own web server (yenapi)');
	const accounts = new Accounts(host.credentials, log);
	configure({accounts, store: new MetaStore(host.dataDir), log, version: VERSION, events: host.events});
	const gate = new RateGate();
	host.server.registerUpgrade(
		DOER_PATH,
		upgradeHandler(gate, ws => {
			void handshake(ws, accounts, gate, log).then(auth => (auth ? admit(auth, ws) : undefined));
		}),
	);
	const binaries = new BinaryStore(host.dataDir);
	const installTokens = new InstallTokens();
	const unroute = registerInstallRoutes(binaries, log, installTokens);
	// A reload (mod reload): the doers connected to this copy are let go (they connect again) and its routes leave web.
	host.onDispose?.(() => {
		unroute();
		closeAll();
	});
	log.debug('plugin loaded');
	return [createDoerCommand({accounts, log, binaries, installTokens})];
};

export default plugin;
