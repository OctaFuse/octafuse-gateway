import { Buffer } from 'node:buffer';
import { scrypt, timingSafeEqual } from 'node:crypto';

const KEY_BYTES = 32;
const FORMAT = 'scrypt$v1';
const HASH_PATTERN = /^scrypt\$v1\$([0-9a-f]{32})\$([0-9a-f]{64})$/;
const DUMMY_SALT = Buffer.alloc(16);
const DUMMY_HASH = Buffer.alloc(KEY_BYTES);
const OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 32 * 1024 * 1024 };

function derive(password: string, salt: Uint8Array): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		scrypt(password, salt, KEY_BYTES, OPTIONS, (error, key) => error ? reject(error) : resolve(key));
	});
}

export async function hashEmployeePassword(password: string): Promise<string> {
	const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16)));
	return [FORMAT, salt.toString('hex'), (await derive(password, salt)).toString('hex')].join('$');
}

export async function verifyEmployeePassword(password: string, hash?: string): Promise<boolean> {
	const match = hash && HASH_PATTERN.exec(hash);
	const salt = match ? Buffer.from(match[1], 'hex') : DUMMY_SALT;
	const expected = match ? Buffer.from(match[2], 'hex') : DUMMY_HASH;
	return timingSafeEqual(await derive(password, salt), expected) && Boolean(match);
}
