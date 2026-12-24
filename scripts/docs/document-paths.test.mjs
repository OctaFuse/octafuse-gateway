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
	const guides = [
		'README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'AGENTS.md', 'packages/admin/AGENTS.md',
		'examples/README.md', 'examples/quick-curl.md', '.changeset/README.md',
	].map(name => resolve(root, name));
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

test('pending release notes use portable links across workspace changelogs', () => {
	const changelog = readFileSync(resolve(root, 'CHANGELOG.md'), 'utf8');
	const unreleased = changelog.split(/^## /m).find(section => /^Unreleased\r?\n/.test(section)) ?? '';
	const changesets = resolve(root, '.changeset');
	const check = (name, text) => {
		for (const [, target] of text.matchAll(/\[[^\]\n]*\]\(([^\s)]+)\)/g)) {
			assert.match(target, /^(?:[a-z][a-z\d+.-]*:|#)/i, name + ' contains a relative link: ' + target);
		}
	};
	check('Unreleased', unreleased);
	for (const name of readdirSync(changesets)) {
		if (name.endsWith('.md') && name !== 'README.md') check(name, readFileSync(resolve(changesets, name), 'utf8'));
	}
});

test('each localized README embeds its own gateway animation', () => {
	for (const lang of ['zh', 'en', 'ja', 'ko']) {
		const name = lang === 'zh' ? 'README.md' : `README.${lang}.md`;
		const asset = `./docs/assets/brand/gateway-flow-${lang}.svg`;
		const readme = readFileSync(resolve(root, name), 'utf8');
		assert.ok(readme.includes(`src="${asset}"`), name);
		const svg = readFileSync(resolve(root, asset), 'utf8');
		assert.ok(svg.startsWith('<svg ') && svg.split('>')[0].includes(`lang="${lang}"`), asset);
	}
});
