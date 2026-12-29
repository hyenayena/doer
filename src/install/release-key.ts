import {createPublicKey, verify} from 'node:crypto';

/**
 * The public halves of yena's release keys (ed25519, raw 32 bytes, base64), the ones the yena app updates with. yenadoer's
 * release workflow signs SHA256SUMS with the private half, so a release somebody else uploads is not taken.
 */
export const RELEASE_KEYS: readonly string[] = ['9QnlKSeEenJQtBD39KlUxEaMRjJQqF+g3IdZZPIMtPo='];

const ED25519_SPKI = Buffer.from('302a300506032b6570032100', 'hex');

/** Throws unless signature (base64) is one of the keys' over bytes. */
export function verifyRelease(bytes: Buffer, signature: string, keys: readonly string[] = RELEASE_KEYS): void {
	const sig = Buffer.from(signature.trim(), 'base64');
	const signed = keys.some(k => verify(null, bytes, createPublicKey({key: Buffer.concat([ED25519_SPKI, Buffer.from(k, 'base64')]), format: 'der', type: 'spki'}), sig));
	if (!signed) throw new Error("The release's SHA256SUMS is not signed with yena's release key");
}
