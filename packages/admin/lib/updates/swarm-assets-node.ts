import { constants } from 'node:fs';
import { copyFile, link, unlink, lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

const hash = (data: Buffer) => createHash('sha256').update(data).digest('hex');
/** Retain immutable assets across rolling versions and old browser tabs, on the shared manager. */
export async function prepareSwarmAssets(adminDir: string, home: string) {
	if (!home || !path.isAbsolute(home) || home === path.parse(home).root) throw new Error('Shared update directory required for Swarm assets');
	const root = await lstat(home);
	if (!root.isDirectory() || root.isSymbolicLink() || (root.mode & 0o077)) throw new Error('Unsafe shared assets directory');
	const target = path.join(home, 'assets');
	const directory = async (dir: string) => {
		await mkdir(dir, { recursive: true, mode: 0o700 });
		const stat = await lstat(dir); if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Unsafe asset directory');
	};
	await directory(target);
	const copy = async (source: string, dest: string): Promise<void> => {
		for (const entry of await readdir(source, { withFileTypes: true })) {
			const from = path.join(source, entry.name); const to = path.join(dest, entry.name);
			if (entry.isSymbolicLink()) throw new Error('Static assets must not be symlinks');
			if (entry.isDirectory()) { await directory(to); await copy(from, to); }
			else if (entry.isFile()) {
				const temp = path.join(dest, `.asset-${randomUUID()}`);
				try { await copyFile(from, temp, constants.COPYFILE_EXCL); await link(temp, to); }
				catch (error) {
					if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
					if (!(await lstat(to)).isFile() || (await lstat(to)).isSymbolicLink() || hash(await readFile(from)) !== hash(await readFile(to))) throw new Error('Immutable asset path collision');
				}
				finally { await unlink(temp).catch(() => {}); }
			}
		}
	};
	await copy(path.join(adminDir, '.next/static'), target);
	return async (req: IncomingMessage, res: ServerResponse) => {
		if (!req.url?.startsWith('/_next/static/')) return false;
		if (!['GET', 'HEAD'].includes(req.method || '')) { res.writeHead(405); res.end(); return true; }
		try {
			const suffix = decodeURIComponent(req.url.split('?')[0].slice('/_next/static/'.length));
			if (!suffix || suffix.split(/[\\/]/).some(part => !part || part === '.' || part === '..') || suffix.includes('\0')) throw new Error('Invalid asset path');
			const file = path.resolve(target, suffix);
			if (!file.startsWith(target + path.sep)) throw new Error('Invalid asset path');
			const stat = await lstat(file); if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe asset');
			const data = await readFile(file);
			const types: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.json': 'application/json', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
			res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'public,max-age=31536000,immutable', 'Content-Length': data.length, 'X-Content-Type-Options': 'nosniff' });
			res.end(req.method === 'HEAD' ? undefined : data);
		} catch { res.writeHead(404); res.end(); }
		return true;
	};
}
