import {fingerprint as wordsOf} from '../deps/host.js';

/** The six words of a doer, from yena's key and its own. */
export const fingerprint = (yenaPub: Uint8Array, doerPub: Uint8Array): string => wordsOf('yenadoer fingerprint v1\0', yenaPub, doerPub);
