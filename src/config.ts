export const PORT_ENV = 'YENA_DOER_PORT';
export const DEFAULT_PORT = 80;
// Inside the container; compose decides which host interface publishes it.
export const BIND = '0.0.0.0';
export const DOER_PATH = '/doer';

export type DoerConfig = {port: number} | {error: string};

export function readDoerConfig(env: NodeJS.ProcessEnv): DoerConfig {
	const raw = env[PORT_ENV];
	if (raw === undefined || raw === '') return {port: DEFAULT_PORT};
	const n = /^\d{1,5}$/.test(raw) ? Number(raw) : NaN;
	return n >= 1 && n <= 65_535 ? {port: n} : {error: `Invalid ${PORT_ENV}: use a port from 1 to 65535`};
}
