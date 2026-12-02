/** The release targets of yena-doer that install.sh can pick from `uname -s` / `uname -m`. */
export const TARGETS = ['aarch64-apple-darwin', 'x86_64-apple-darwin', 'aarch64-unknown-linux-musl', 'x86_64-unknown-linux-musl'] as const;
export type Target = (typeof TARGETS)[number];
export const isTarget = (v: unknown): v is Target => (TARGETS as readonly unknown[]).includes(v);

const ELF_MACHINE: Partial<Record<Target, number>> = {'aarch64-unknown-linux-musl': 0xb7, 'x86_64-unknown-linux-musl': 0x3e};
const MACHO_CPU: Partial<Record<Target, number>> = {'aarch64-apple-darwin': 0x0100000c, 'x86_64-apple-darwin': 0x01000007};

/** Refuses anything that is not a 64-bit executable for that target (a wrong file under a right name). */
export function checkBinary(target: Target, b: Uint8Array): string | undefined {
	const buf = Buffer.from(b.buffer, b.byteOffset, b.byteLength);
	if (buf.length < 64) return 'too small to be a program';
	const elf = ELF_MACHINE[target];
	if (elf !== undefined) {
		if (buf.readUInt32BE(0) !== 0x7f454c46 || buf[4] !== 2 || buf[5] !== 1) return 'not a 64-bit little-endian ELF file';
		if (buf.readUInt16LE(18) !== elf) return `an ELF file for another architecture than ${target}`;
		return undefined;
	}
	if (buf.readUInt32LE(0) !== 0xfeedfacf) return 'not a 64-bit Mach-O file';
	if (buf.readUInt32LE(4) !== MACHO_CPU[target]) return `a Mach-O file for another architecture than ${target}`;
	return undefined;
}

/** The target of the machine yena itself runs on (the container), for "doer binaries build". */
export function nativeLinuxTarget(arch: string = process.arch): Target | undefined {
	return arch === 'arm64' ? 'aarch64-unknown-linux-musl' : arch === 'x64' ? 'x86_64-unknown-linux-musl' : undefined;
}
