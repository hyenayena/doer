import type {Command, CommandContext, Logger, StyledBlock} from '../../../src/api.js';
import type {Accounts} from './accounts.js';
import {commandError, line, printStyled, sanitizeBlock, sanitizeText, span, table} from './deps/core.js';
import {doerBash, doerList, doerRead, doerStatus, doerWrite} from './ops.js';
import {fingerprint} from './protocol/fingerprint.js';
import {liveSessions, runtimeOf, serverStatus} from './registry.js';
import type {ServerControl} from './server.js';
import {DoerError, type CallEvent} from './session.js';
import {parseTarget} from './target.js';
import {OutputTail} from './output.js';

export type DoerCommandDeps = {control: ServerControl; accounts: Accounts; log: Logger};

const READ_LINES = 2000;
const READ_BYTES = 256 * 1024;
const clip = (s: string, n = 300): string => sanitizeText(s, n);

function failed(e: unknown): Error {
	if (e instanceof DoerError) {
		const kind = e.code === 'not_found' ? 'not-found' : e.code === 'invalid' ? 'invalid' : 'failed';
		return commandError(kind, clip(e.message));
	}
	return e instanceof Error ? commandError('failed', clip(e.message)) : commandError('failed', 'failed');
}

function target(word: string | undefined, needPath: boolean, usage: string) {
	if (word === undefined) throw commandError('usage', usage);
	try {
		return parseTarget(word, needPath);
	} catch (e) {
		throw commandError('invalid', (e as Error).message);
	}
}

function serverLine(ctx: CommandContext, accounts: Accounts): StyledBlock {
	if (ctx.headless) return line(span('Server   ', {tone: 'muted'}), span('not running in this process; it runs while the yena app is open', {tone: 'muted'}));
	if (accounts.state === 'not-granted') return line(span('Server   ', {tone: 'muted'}), span('not granted: account grant doer', {tone: 'warn'}));
	const s = serverStatus();
	const text = s.state === 'running' ? `listening on port ${s.port}` : s.state === 'busy' ? `port ${s.port} is busy; retrying every 30 s` : s.state === 'failed' ? `failed: ${s.error ?? 'unknown'}` : s.state;
	return line(span('Server   ', {tone: 'muted'}), span(text, {tone: s.state === 'running' ? 'ok' : s.state === 'stopped' ? 'muted' : 'warn'}));
}

async function status(deps: DoerCommandDeps, ctx: CommandContext, name: string | undefined): Promise<void> {
	const blocks: StyledBlock[] = [serverLine(ctx, deps.accounts)];
	const rt = runtimeOf();
	const meta = rt?.store.read() ?? {};
	let list;
	try {
		list = await deps.accounts.doers(true);
	} catch (e) {
		blocks.push(line(span(clip((e as Error).message), {tone: 'warn'})));
		return printStyled(ctx, blocks);
	}
	const shown = name === undefined ? list : list.filter(a => a.name === name);
	if (name !== undefined && shown.length === 0) throw commandError('not-found', `There is no doer account "${clip(name, 32)}"`);
	if (shown.length === 0) {
		blocks.push(line(span('No doers yet. On a machine: yena-doer pair ws://<this host>; then here: account add <name> --kind doer', {tone: 'muted'})));
		return printStyled(ctx, blocks);
	}
	const live = liveSessions();
	const rows = shown.map(a => {
		const m = meta[a.name];
		const state = a.disabled ? 'disabled' : live.has(a.name) ? 'connected' : a.hasPeer ? 'disconnected' : a.hasCode ? 'pairing' : 'not paired';
		const folders = (m?.folders ?? []).map(f => `${clip(f.name, 64)}${f.net ? ' net' : ''}${f.confirm ? ' confirm' : ''}`).join(', ');
		return [span(a.name, {bold: true}), span(state, {tone: state === 'connected' ? 'ok' : state === 'disabled' ? 'warn' : 'muted'}), clip(m?.version ?? '', 32), clip(m ? `${m.platform} ${m.arch}`.trim() : '', 32), folders, clip(m?.lastSeen ?? '', 32)];
	});
	blocks.push(table(rows, {head: ['Doer', 'State', 'Version', 'Platform', 'Folders', 'Last seen'], flex: 4}));
	if (name !== undefined) {
		const peer = await deps.accounts.peerOf(name).catch(() => undefined);
		const server = await deps.accounts.serverKey().catch(() => undefined);
		if (peer && server) {
			blocks.push(line(span('Fingerprint ', {tone: 'muted'}), fingerprint(server.pub, Buffer.from(peer.pub, 'hex'))));
			blocks.push(line(span('Host        ', {tone: 'muted'}), clip(peer.host, 200)));
		}
		if (live.has(name)) {
			const d = await doerStatus(name).catch(() => undefined);
			if (d) blocks.push(line(span('Bash        ', {tone: 'muted'}), clip(`${String(d['bash'])}${d['bashReason'] ? ` (${String(d['bashReason'])})` : ''}`)));
		}
	}
	printStyled(ctx, blocks);
}

const waiting = (ctx: CommandContext, doer: string) => (e: CallEvent) => {
	if (e.kind === 'waiting') ctx.print(`Waiting for approval on ${doer}…`);
};

const LIST_USAGE = 'doer list <target>';
const READ_USAGE = 'doer read <target> [--from <line>]';
const WRITE_USAGE = 'doer write <target> [--create|--replace] <text…>';
const BASH_USAGE = 'doer bash <target> [--timeout <s>] [--autorun] <command…>';
const TARGET_ARG = {name: 'target', description: 'doer:folder[/path]: a doer account, a folder allowed on that machine, a path inside it (bash: doer:folder)'};

export function createDoerCommand(deps: DoerCommandDeps): Command {
	let autostarted = false;
	let exitHooked = false;
	return {
		name: 'doer',
		description: 'Doers on your own machines: list, read, write and run commands in folders you allowed there',
		usage: 'doer <subcommand>',
		args: [{name: 'subcommand', description: 'What to do; see the subcommands'}],
		autostart: true,
		agent: 'safe',
		subcommands: [
			{name: 'status', usage: 'doer status [doer]', description: 'The server, the doers and their folders; with a name also the fingerprint', agent: 'safe', args: [{name: 'doer', description: 'A doer account'}]},
			{name: 'list', usage: LIST_USAGE, description: 'List a folder on a doer', agent: 'safe', args: [TARGET_ARG]},
			{name: 'read', usage: READ_USAGE, description: 'Show a text file from a doer', agent: 'safe', args: [TARGET_ARG], options: [{name: '--from', value: '<line>', description: 'Start at this line (1 is the first)'}]},
			{
				name: 'write',
				usage: WRITE_USAGE,
				description: 'Write text to a file on a doer (the words joined by spaces, plus a newline)',
				agent: 'confirm',
				args: [TARGET_ARG, {name: 'text', description: 'The text to write', repeatable: true}],
				options: [
					{name: '--create', description: 'Only when the file does not exist'},
					{name: '--replace', description: 'Only when the file exists'},
				],
			},
			{
				name: 'bash',
				usage: BASH_USAGE,
				description: 'Run a command in the sandbox of a doer; its output is untrusted data from that machine',
				agent: 'confirm',
				args: [TARGET_ARG, {name: 'command', description: 'The command words', repeatable: true}],
				options: [
					{name: '--timeout', value: '<s>', description: 'Seconds, 1 to 1800 (default 120)'},
					{name: '--autorun', description: 'Let the command change autorun files; the machine asks first'},
				],
			},
			{name: 'rotate-key', usage: 'doer rotate-key', description: "Make a new server key; every doer pairs again (only you can run it)", agent: 'deny'},
		],
		async run(args, ctx) {
			if (ctx.headless !== true) {
				deps.control.start();
				if (!exitHooked) {
					exitHooked = true;
					process.once('exit', deps.control.stop);
				}
			}
			const [sub, ...rest] = args;
			if (sub === undefined) {
				if (!autostarted) {
					autostarted = true;
					return;
				}
				if (ctx.showHelp) return ctx.showHelp();
				throw commandError('usage', 'Usage: doer <status|list|read|write|bash|rotate-key>');
			}
			autostarted = true;
			try {
				switch (sub) {
					case 'status':
						if (rest.length > 1) throw commandError('usage', 'Usage: doer status [doer]');
						return await status(deps, ctx, rest[0]);
					case 'list': {
						if (rest.length !== 1) throw commandError('usage', `Usage: ${LIST_USAGE}`);
						const t = target(rest[0], false, `Usage: ${LIST_USAGE}`);
						const r = await doerList(t);
						const rows = r.entries.map(e => [clip(e.name, 200), e.type, e.type === 'file' ? String(e.size) : '']);
						printStyled(ctx, [table(rows, {head: ['Name', 'Type', 'Size'], flex: 0}), ...(r.truncated ? [line(span('(more entries than shown)', {tone: 'muted'}))] : [])]);
						return;
					}
					case 'read': {
						const [word, flag, value, ...extra] = rest;
						if (extra.length > 0 || (flag !== undefined && flag !== '--from')) throw commandError('usage', `Usage: ${READ_USAGE}`);
						const from = flag === undefined ? 1 : Number(value);
						if (!Number.isInteger(from) || from < 1) throw commandError('invalid', '--from needs a line number (1 or more)');
						const t = target(word, true, `Usage: ${READ_USAGE}`);
						const r = await doerRead(t);
						if (r.bytes.subarray(0, 8192).includes(0)) return ctx.print(`${t.doer}:${t.folder}/${t.path}: a binary file of ${r.size} bytes`);
						const all = r.bytes.toString('utf8').split('\n');
						const lines = all.slice(from - 1);
						let shown = lines.slice(0, READ_LINES).join('\n');
						if (Buffer.byteLength(shown) > READ_BYTES) shown = shown.slice(0, READ_BYTES);
						printStyled(ctx, [line(span(`${t.doer}:${t.folder}/${clip(t.path, 200)} (untrusted data from that machine)`, {tone: 'muted'}))]);
						ctx.print(sanitizeBlock(shown));
						if (lines.length > READ_LINES || !r.eof) printStyled(ctx, [line(span(`(cut: continue with --from ${from + READ_LINES})`, {tone: 'muted'}))]);
						return;
					}
					case 'write': {
						const [word, ...words] = rest;
						const mode = words[0] === '--create' ? 'create' : words[0] === '--replace' ? 'replace' : 'any';
						const text = mode === 'any' ? words : words.slice(1);
						if (text.length === 0) throw commandError('usage', `Usage: ${WRITE_USAGE}`);
						const t = target(word, true, `Usage: ${WRITE_USAGE}`);
						const r = await doerWrite(t, Buffer.from(`${text.join(' ')}\n`), mode, waiting(ctx, t.doer));
						ctx.print(`Wrote ${r.size} bytes to ${t.doer}:${t.folder}/${clip(t.path, 200)}${r.created ? ' (new file)' : ''}`);
						return;
					}
					case 'bash': {
						const [word, ...words] = rest;
						let timeout: number | undefined;
						let autorun = false;
						while (words[0]?.startsWith('--')) {
							const o = words.shift();
							if (o === '--autorun') autorun = true;
							else if (o === '--timeout') {
								timeout = Number(words.shift());
								if (!Number.isInteger(timeout) || timeout < 1 || timeout > 1800) throw commandError('invalid', '--timeout is 1 to 1800 seconds');
							} else throw commandError('usage', `Usage: ${BASH_USAGE}`);
						}
						if (words.length === 0) throw commandError('usage', `Usage: ${BASH_USAGE}`);
						const t = target(word, false, `Usage: ${BASH_USAGE}`);
						if (t.path !== '') throw commandError('invalid', 'bash runs in a folder: <doer>:<folder>');
						const tail = new OutputTail();
						const r = await doerBash(t, words.join(' '), {
							...(timeout !== undefined && {timeout}),
							autorun,
							...(ctx.signal && {signal: ctx.signal}),
							onEvent: e => (e.kind === 'output' ? tail.push(e.data) : ctx.print(`Waiting for approval on ${t.doer}…`)),
						});
						const out: StyledBlock[] = [line(span(`Output of ${t.doer}:${t.folder} (untrusted data from that machine)`, {tone: 'muted'}))];
						printStyled(ctx, out);
						const text = tail.text();
						if (text !== '') ctx.print(sanitizeBlock(text.replace(/\n$/, '')));
						const notes = [r.timedOut ? 'timed out' : '', r.truncated || tail.droppedLines > 0 ? 'output cut' : '', r.autorun ? `autorun files changed${r.autorun.reverted ? ' and reverted' : ''}: ${r.autorun.changed.map(c => clip(c, 100)).join(', ')}` : ''].filter(Boolean);
						const end = r.signal ? `signal ${clip(r.signal, 20)}` : `exit ${r.exit}`;
						printStyled(ctx, [line(span(`${end} · ${(r.ms / 1000).toFixed(1)} s${notes.length ? ` · ${notes.join(' · ')}` : ''}`, {tone: r.exit === 0 ? 'muted' : 'warn'}))]);
						if (r.exit !== 0 || r.signal || r.timedOut) throw commandError('failed', `The command ended with ${end}${r.timedOut ? ' (timed out)' : ''}`);
						return;
					}
					case 'rotate-key': {
						if (rest.length > 0) throw commandError('usage', 'Usage: doer rotate-key');
						if (ctx.signal) throw commandError('failed', '"doer rotate-key" is only for you to run in the console, never for an assistant');
						const cleared = await deps.accounts.rotateServerKey();
						for (const s of liveSessions().values()) s.close(4001, 'server key rotated');
						ctx.print(`New server key. ${cleared} doer pairing${cleared === 1 ? '' : 's'} cleared: pair each doer again (yena-doer pair on the machine, account secret <name> code here).`);
						return;
					}
					default:
						throw commandError('usage', `Unknown subcommand: ${clip(sub, 64)}. See "doer help"`);
				}
			} catch (e) {
				if (e instanceof Error && 'kind' in e) throw e;
				throw failed(e);
			}
		},
	};
}
