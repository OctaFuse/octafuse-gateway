import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	buildCustomProviderIcon,
	CUSTOM_PROVIDER_ACCENTS,
	generateCustomProviderId,
	rerollCustomProviderId,
} from './custom-provider-icon';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('custom provider icon generator', () => {
	it('produces deterministic specs for identical seeds', () => {
		const a = buildCustomProviderIcon('provider-alpha-001');
		const b = buildCustomProviderIcon('  provider-alpha-001  ');
		assert.deepEqual(a, b);
	});

	it('generates horizontally symmetric 4x4 grid cells within bounds', () => {
		const coords = [2, 7.25, 12.5, 17.75];
		for (let i = 0; i < 30; i += 1) {
			const spec = buildCustomProviderIcon(`seed-${i}-${i * 17}`);
			assert.ok(
				(CUSTOM_PROVIDER_ACCENTS as readonly string[]).includes(spec.accent),
				`accent ${spec.accent} should be from palette`
			);
			assert.ok(spec.cells.length >= 6 && spec.cells.length <= 12, `cell count ${spec.cells.length}`);

			const cellSet = new Set(spec.cells.map((cell) => `${cell.x}:${cell.y}`));
			for (const cell of spec.cells) {
				assert.ok(cell.x >= 2 && cell.x + cell.size <= 22);
				assert.ok(cell.y >= 2 && cell.y + cell.size <= 22);
				const col = coords.indexOf(cell.x);
				assert.notEqual(col, -1);
				const mirrorX = coords[3 - col];
				assert.ok(cellSet.has(`${mirrorX}:${cell.y}`), 'cells must be horizontally symmetric');
				if (col === 1 || col === 2) {
					assert.equal(cell.opacity, 1);
				} else {
					assert.equal(cell.opacity, 0.72);
				}
			}
		}
	});

	it('produces visual variety across 20 sample seeds', () => {
		const signatures = new Set<string>();
		const accents = new Set<string>();
		for (let i = 0; i < 20; i += 1) {
			const spec = buildCustomProviderIcon(`custom-gw-${i}`);
			signatures.add(`${spec.accent}:${spec.mask}:${spec.style}`);
			accents.add(spec.accent);
		}
		assert.ok(signatures.size >= 15, `expected varied signatures, got ${signatures.size}`);
		assert.ok(accents.size >= 6, `expected varied accents, got ${accents.size}`);
	});

	it('generates valid RFC 4122 v4 UUIDs', () => {
		const ids = new Set<string>();
		for (let i = 0; i < 10; i += 1) {
			const id = generateCustomProviderId();
			assert.match(id, UUID_V4_RE);
			ids.add(id);
		}
		assert.equal(ids.size, 10);
	});

	it('rerolls to a visually different icon from the current seed', () => {
		const initial = generateCustomProviderId();
		const initialSpec = buildCustomProviderIcon(initial);
		for (let i = 0; i < 10; i += 1) {
			const next = rerollCustomProviderId(initial);
			assert.match(next, UUID_V4_RE);
			assert.notEqual(next, initial);
			const nextSpec = buildCustomProviderIcon(next);
			assert.ok(
				nextSpec.accent !== initialSpec.accent || nextSpec.mask !== initialSpec.mask,
				'rerolled icon must differ visually in accent or mask'
			);
		}
	});
});
