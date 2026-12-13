import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { test } from 'node:test';

const root = resolve(import.meta.dirname, '../..');

// Release notes and migration runbooks describe historical checkouts.
function* currentDocs(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = resolve(dir, entry.name);
		if (entry.isDirectory()) {
			if (!['releases', 'migrations'].includes(entry.name)) yield* currentDocs(path);
		} else if (entry.name.endsWith('.md')) {
			yield path;
		}
	}
}

test('current guides resolve relative links and literal package source paths', () => {
	const missing = [];
	const guides = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'packages/admin/AGENTS.md'].map(name => resolve(root, name));
	for (const file of [...guides, ...currentDocs(resolve(root, 'docs'))]) {
		let fence;
		const lines = readFileSync(file, 'utf8').split('\n');
		for (const [index, line] of lines.entries()) {
			const marker = line.trimStart().match(/^(`{3,}|~{3,})/)?.[1];
			if (marker) {
				if (!fence) fence = marker;
				else if (marker.startsWith(fence)) fence = undefined;
				continue;
			}
			if (fence) continue;
			const check = (base, path) => {
				if (!existsSync(resolve(base, path))) missing.push(`${relative(root, file)}:${index + 1} → ${path}`);
			};
			for (const [, path] of line.matchAll(/\]\(([^\s)#?]+)/g)) {
				if (/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(path)) continue;
				check(dirname(file), decodeURIComponent(path));
			}
			for (const [, path] of line.matchAll(/`(packages\/[\w./-]+\.tsx?)`/g)) {
				check(root, path);
			}
		}
	}
	assert.deepEqual(missing, []);
});
