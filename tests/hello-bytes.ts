export function hello(mode: 'pair' | 'connect', id?: Buffer): Buffer {
	return Buffer.concat([Buffer.from('YDO1'), Buffer.from([mode === 'pair' ? 1 : 2]), ...(id ? [id] : [])]);
}
