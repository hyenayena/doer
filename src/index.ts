import type {ModulePlugin} from '../../../src/api.js';
import {Accounts} from './accounts.js';
import {createDoerCommand} from './commands.js';
import {registerUpgrade} from './deps/web.js';
import {DOER_PATH} from './config.js';
import {handshake} from './handshake.js';
import {noopLog} from './log.js';
import {admit, configure} from './registry.js';
import {MetaStore} from './store.js';
import {upgradeHandler} from './ws/http.js';
import {registerInstallRoutes} from './install/routes.js';
import {BinaryStore} from './install/store.js';
import {InstallTokens} from './install/tokens.js';
import {fileURLToPath} from 'node:url';
import {RateGate} from './ws/rate.js';

const VERSION = '0.3.0';

const plugin: ModulePlugin = host => {
	const log = (host.log ?? noopLog).child('doer');
	const accounts = new Accounts(host.credentials, log);
	configure({accounts, store: new MetaStore(host.dataDir), log, version: VERSION, events: host.events});
	const gate = new RateGate();
	registerUpgrade({
		module: 'doer',
		path: DOER_PATH,
		handle: upgradeHandler(gate, ws => {
			void handshake(ws, accounts, gate, log).then(auth => (auth ? admit(auth, ws) : undefined));
		}),
	});
	const binaries = new BinaryStore(host.dataDir);
	const installTokens = new InstallTokens();
	registerInstallRoutes(binaries, log, installTokens);
	log.debug('plugin loaded');
	return [createDoerCommand({accounts, log, binaries, installTokens, moduleDir: fileURLToPath(new URL('..', import.meta.url))})];
};

export default plugin;
