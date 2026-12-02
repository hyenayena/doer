const MAX_BYTES = 64 * 1024;
const MAX_LINES = 2000;

/** The last 64 KiB and 2000 lines of a command's output, with what was dropped. */
export class OutputTail {
	#text = '';
	bytes = 0;
	droppedLines = 0;

	push(chunk: string): void {
		this.bytes += Buffer.byteLength(chunk);
		this.#text += chunk;
		if (this.#text.length > MAX_BYTES * 2) this.#trim();
	}

	#trim(): void {
		let t = this.#text;
		if (Buffer.byteLength(t) > MAX_BYTES) {
			const cut = t.length - MAX_BYTES;
			this.droppedLines += (t.slice(0, cut).match(/\n/g) ?? []).length;
			t = t.slice(cut);
		}
		const lines = t.split('\n');
		if (lines.length > MAX_LINES) {
			this.droppedLines += lines.length - MAX_LINES;
			t = lines.slice(-MAX_LINES).join('\n');
		}
		this.#text = t;
	}

	text(): string {
		this.#trim();
		return this.#text;
	}
}
