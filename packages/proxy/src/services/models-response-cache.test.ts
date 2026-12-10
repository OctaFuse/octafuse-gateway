import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import {
	buildModelsCacheKey,
	MODELS_RESPONSE_CACHE_TTL_SECONDS,
	readModelsCache,
	resolveModelsCache,
	withModelsCache,
	writeModelsCache,
	type ModelsCacheKeyParams,
} from './models-response-cache';

/** 极简 CacheStorage mock：Map<url, Response>，支持 match/put/delete。 */
class MockCache {
	store = new Map<string, Response>();
	async match(req: string | Request): Promise<Response | undefined> {
		const url = typeof req === 'string' ? req : req.url;
		const hit = this.store.get(url);
		return hit ? hit.clone() : undefined;
	}
	async put(req: string | Request, res: Response): Promise<void> {
		const url = typeof req === 'string' ? req : req.url;
		this.store.set(url, res.clone());
	}
	async delete(req: string | Request): Promise<boolean> {
		const url = typeof req === 'string' ? req : req.url;
		return this.store.delete(url);
	}
}

const g = globalThis as unknown as { caches?: unknown };
let originalCaches: unknown;
let mockCache: MockCache;

beforeEach(() => {
	originalCaches = g.caches;
	mockCache = new MockCache();
	g.caches = { default: mockCache };
});

afterEach(() => {
	if (originalCaches === undefined) delete g.caches;
	else g.caches = originalCaches;
});

function keyParams(overrides?: Partial<ModelsCacheKeyParams>): ModelsCacheKeyParams {
	return {
		keyId: 'key-1',
		chargedCostFactors: null,
		...overrides,
	};
}

describe('buildModelsCacheKey', () => {
	it('按 keyId 隔离', () => {
		const a = buildModelsCacheKey(keyParams({ keyId: 'key-A' })).url;
		const b = buildModelsCacheKey(keyParams({ keyId: 'key-B' })).url;
		assert.notEqual(a, b);
	});

	it('按 chargedCostFactors 隔离（避免不同用户 discounts 串号）', () => {
		const a = buildModelsCacheKey(keyParams({ chargedCostFactors: null })).url;
		const b = buildModelsCacheKey(keyParams({ chargedCostFactors: '{"gpt-4o":0.5}' })).url;
		assert.notEqual(a, b);
	});

	it('按 route_groups / kind 隔离', () => {
		const base = buildModelsCacheKey(keyParams()).url;
		const rg = buildModelsCacheKey(keyParams({ routeGroups: 'default,free,web' })).url;
		const kind = buildModelsCacheKey(keyParams({ kind: 'image' })).url;
		assert.notEqual(base, rg);
		assert.notEqual(base, kind);
		assert.notEqual(rg, kind);
	});

	it('相同参数得到相同 key', () => {
		const a = buildModelsCacheKey(keyParams({ keyId: 'k', chargedCostFactors: null, kind: 'llm' })).url;
		const b = buildModelsCacheKey(keyParams({ keyId: 'k', chargedCostFactors: null, kind: 'llm' })).url;
		assert.equal(a, b);
	});
});

describe('resolveModelsCache', () => {
	it('Workers 环境返回 caches.default', () => {
		assert.equal(resolveModelsCache(), (g.caches as { default: unknown }).default);
	});

	it('无 caches 全局返回 null（Node/单测降级）', () => {
		delete g.caches;
		assert.equal(resolveModelsCache(), null);
	});
});

describe('withModelsCache', () => {
	it('未命中时计算并写缓存，命中时跳过计算', async () => {
		const key = buildModelsCacheKey(keyParams({ keyId: 'k1' }));
		let computeCount = 0;
		const compute = async () => {
			computeCount += 1;
			return new Response(JSON.stringify({ data: [{ id: 'm1' }], object: 'list' }), {
				status: 200,
				headers: { 'Content-Type': 'application/json' },
			});
		};

		const first = await withModelsCache(key, compute);
		assert.equal(first.status, 200);
		assert.equal(computeCount, 1);
		assert.deepEqual(await first.json(), { data: [{ id: 'm1' }], object: 'list' });

		// 写缓存应带 max-age
		const cachedRaw = await mockCache.match(key);
		assert.ok(cachedRaw);
		assert.match(cachedRaw!.headers.get('Cache-Control') ?? '', /max-age=\d+/);

		// 第二次命中，compute 不再执行
		const second = await withModelsCache(key, compute);
		assert.equal(computeCount, 1);
		assert.deepEqual(await second.json(), { data: [{ id: 'm1' }], object: 'list' });
	});

	it('bypass=true 时跳过缓存读写', async () => {
		const key = buildModelsCacheKey(keyParams({ keyId: 'k2' }));
		let computeCount = 0;
		const compute = async () => {
			computeCount += 1;
			return new Response('{}');
		};
		await withModelsCache(key, compute, { bypass: true });
		await withModelsCache(key, compute, { bypass: true });
		assert.equal(computeCount, 2);
		assert.equal(mockCache.store.size, 0);
	});

	it('无 caches 环境等价直接计算，不缓存', async () => {
		delete g.caches;
		const key = buildModelsCacheKey(keyParams({ keyId: 'k3' }));
		let computeCount = 0;
		const compute = async () => {
			computeCount += 1;
			return new Response('ok');
		};
		const a = await withModelsCache(key, compute);
		const b = await withModelsCache(key, compute);
		assert.equal(await a.text(), 'ok');
		assert.equal(await b.text(), 'ok');
		assert.equal(computeCount, 2);
	});

	it('不同 keyId 不会读到彼此缓存', async () => {
		const keyA = buildModelsCacheKey(keyParams({ keyId: 'A' }));
		const keyB = buildModelsCacheKey(keyParams({ keyId: 'B' }));
		const computeA = async () => new Response('A-data');
		const computeB = async () => new Response('B-data');
		await withModelsCache(keyA, computeA);
		await withModelsCache(keyB, computeB);
		assert.equal(await (await withModelsCache(keyA, computeA)).text(), 'A-data');
		assert.equal(await (await withModelsCache(keyB, computeB)).text(), 'B-data');
	});

	it('waitUntil 回调被调用（边缘异步落缓存）', async () => {
		const key = buildModelsCacheKey(keyParams({ keyId: 'k4' }));
		let waited = 0;
		await withModelsCache(key, async () => new Response('x'), {
			waitUntil: () => {
				waited += 1;
			},
		});
		assert.equal(waited, 1);
	});
});

describe('readModelsCache / writeModelsCache', () => {
	it('write 后 read 能取回，且无缓存环境 read 返回 null', async () => {
		const key = buildModelsCacheKey(keyParams({ keyId: 'k5' }));
		assert.equal(await readModelsCache(key), null);
		await writeModelsCache(key, new Response('{"ok":true}'));
		const hit = await readModelsCache(key);
		assert.ok(hit);
		assert.equal(await hit!.text(), '{"ok":true}');
		assert.match(hit!.headers.get('Cache-Control') ?? '', new RegExp(`max-age=${MODELS_RESPONSE_CACHE_TTL_SECONDS}`));
	});
});
