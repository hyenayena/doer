import {LIMITS} from '../limits.js';

export const normalizeIp = (ip: string | undefined): string => (ip ?? 'unknown').replace(/^::ffff:/, '');

type Entry = {upgrades: number[]; failures: number[]; blockedUntil: number; open: number};

/** Per-IP counters: upgrades per minute, open unauthenticated sockets, failed handshakes and blocks. */
export class RateGate {
	readonly #ips = new Map<string, Entry>();
	#unauthenticated = 0;
	readonly #now: () => number;

	constructor(now: () => number = Date.now) {
		this.#now = now;
	}

	#entry(ip: string): Entry {
		let e = this.#ips.get(ip);
		if (!e) {
			if (this.#ips.size >= LIMITS.trackedIps) {
				const oldest = this.#ips.keys().next().value;
				if (oldest !== undefined) this.#ips.delete(oldest);
			}
			e = {upgrades: [], failures: [], blockedUntil: 0, open: 0};
			this.#ips.set(ip, e);
		}
		return e;
	}

	/** May this IP open one more unauthenticated socket now? Counts it when yes. */
	admit(ip: string): boolean {
		const now = this.#now();
		const e = this.#entry(ip);
		if (e.blockedUntil > now) return false;
		e.upgrades = e.upgrades.filter(t => now - t < 60_000);
		if (e.upgrades.length >= LIMITS.upgradesPerIpPerMinute) return false;
		if (e.open >= LIMITS.unauthenticatedPerIp || this.#unauthenticated >= LIMITS.unauthenticated) return false;
		e.upgrades.push(now);
		e.open++;
		this.#unauthenticated++;
		return true;
	}

	/** The socket finished its handshake (ok) or closed before it. */
	release(ip: string): void {
		const e = this.#ips.get(ip);
		if (e && e.open > 0) e.open--;
		if (this.#unauthenticated > 0) this.#unauthenticated--;
	}

	fail(ip: string): void {
		const now = this.#now();
		const e = this.#entry(ip);
		e.failures = e.failures.filter(t => now - t < LIMITS.failedWindowMs);
		e.failures.push(now);
		if (e.failures.length >= LIMITS.failedHandshakesPerIp) e.blockedUntil = now + LIMITS.blockMs;
	}
}
