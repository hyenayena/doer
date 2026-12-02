/** Caps on the public install routes, against a flood of downloads (they need no sign-in). */
export const DOWNLOAD_LIMITS = {
	windowMs: 10 * 60_000,
	scriptsPerIp: 30,
	binariesPerIp: 6,
	binariesPerHour: 60,
	bytesPerHour: 1024 * 1024 * 1024,
	trackedIps: 1000,
} as const;

type Kind = 'script' | 'binary';

export type Verdict = {ok: true} | {ok: false; retryAfter: number};

/**
 * Per IP and for everyone: a sliding window per IP and kind, and an hourly cap on binaries and bytes. On a Mac,
 * Docker shows every client as one gateway address, so the global caps are the ones that bite there.
 */
export class DownloadLimiter {
	readonly #perIp = new Map<string, number[]>();
	#global: {at: number; bytes: number}[] = [];
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	admit(ip: string, kind: Kind, bytes = 0): Verdict {
		const now = this.#now();
		const key = `${kind}:${ip}`;
		const recent = (this.#perIp.get(key) ?? []).filter(t => now - t < DOWNLOAD_LIMITS.windowMs);
		const cap = kind === 'script' ? DOWNLOAD_LIMITS.scriptsPerIp : DOWNLOAD_LIMITS.binariesPerIp;
		if (recent.length >= cap) return {ok: false, retryAfter: Math.ceil((DOWNLOAD_LIMITS.windowMs - (now - (recent[0] as number))) / 1000)};
		if (kind === 'binary') {
			this.#global = this.#global.filter(g => now - g.at < 3_600_000);
			const used = this.#global.reduce((n, g) => n + g.bytes, 0);
			if (this.#global.length >= DOWNLOAD_LIMITS.binariesPerHour || used + bytes > DOWNLOAD_LIMITS.bytesPerHour) {
				return {ok: false, retryAfter: Math.ceil((3_600_000 - (now - (this.#global[0]?.at ?? now))) / 1000)};
			}
			this.#global.push({at: now, bytes});
		}
		if (!this.#perIp.has(key) && this.#perIp.size >= DOWNLOAD_LIMITS.trackedIps) this.#perIp.delete(this.#perIp.keys().next().value as string);
		recent.push(now);
		this.#perIp.set(key, recent);
		return {ok: true};
	}
}
