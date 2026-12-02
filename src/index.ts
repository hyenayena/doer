import type {ModulePlugin} from '../../../src/api.js';
import {Accounts} from './accounts.js';
import {createDoerCommand} from './commands.js';
import {BIND, readDoerConfig} from './config.js';
import {noopLog} from './log.js';
import {configure, setServerStatus} from './registry.js';
import {createServerControl, type ServerControl} from './server.js';
import {MetaStore} from './store.js';

const VERSION = '0.1.0';

const plugin: ModulePlugin = host => {
	const log = (host.log ?? noopLog).child('doer');
	const config = readDoerConfig(process.env);
	const accounts = new Accounts(host.credentials, log);
	configure({accounts, store: new MetaStore(host.dataDir), log, version: VERSION, events: host.events});
	let created: ServerControl | undefined;
	const control: ServerControl = {
		start() {
			if ('error' in config) return setServerStatus({state: 'failed', error: config.error});
			created ??= createServerControl({port: config.port, bind: BIND, accounts, log});
			created.start();
		},
		stop() {
			created?.stop();
		},
		status() {
			return created ? created.status() : {state: 'stopped'};
		},
	};
	log.debug('plugin loaded');
	return [createDoerCommand({control, accounts, log})];
};

export default plugin;
