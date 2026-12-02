import {LIMITS} from './limits.js';

export type Target = {doer: string; folder: string; path: string};

const DOER = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `<doer>:<folder>[/<path>]`, the path relative to the folder as on the machine. */
export function parseTarget(text: string, needPath = false): Target {
	const colon = text.indexOf(':');
	if (colon <= 0) throw new Error('Name a target as <doer>:<folder>[/<path>]');
	const doer = text.slice(0, colon);
	const rest = text.slice(colon + 1);
	const slash = rest.indexOf('/');
	const folder = slash < 0 ? rest : rest.slice(0, slash);
	const p = slash < 0 ? '' : rest.slice(slash + 1).replace(/\/+$/, '');
	if (!DOER.test(doer)) throw new Error('A doer name is a-z, 0-9, "-" and "_"');
	if (!FOLDER.test(folder)) throw new Error('A folder name is letters, digits, ".", "_" and "-"');
	if (p.length > LIMITS.pathMax || p.includes('\0') || p.startsWith('/') || (p !== '' && p.split('/').some(s => s === '' || s === '.' || s === '..'))) {
		throw new Error('The path must stay inside the folder (no "..", no empty parts)');
	}
	if (needPath && p === '') throw new Error('Name a file: <doer>:<folder>/<path>');
	return {doer, folder, path: p};
}
