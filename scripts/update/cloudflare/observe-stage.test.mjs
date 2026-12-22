import test from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const root = fileURLToPath(new URL('../../../', import.meta.url));
let compiled;
async function observer() {
	if (compiled) return compiled;
	compiled = (async () => {
		const dir = path.join(root, 'node_modules/.cache');
		await mkdir(dir, { recursive: true });
		const temp = await mkdtemp(path.join(dir, 'issue300-observe-'));
		const outfile = path.join(temp, 'observe.mjs');
		await build({
			entryPoints: [path.join(root, 'scripts/update/cloudflare/observe-stage.mjs')],
			outfile,
			bundle: true,
			format: 'esm',
			platform: 'node',
			packages: 'external',
			plugins: [
				{
					name: 'deterministic-observation-inputs',
					setup(b) {
						b.onResolve({ filter: /^node:timers\/promises$/ }, () => ({
							path: 'clock',
							namespace: 'acceptance',
						}));
						b.onResolve({ filter: /\/observation\.mjs$/ }, () => ({
							path: 'telemetry',
							namespace: 'acceptance',
						}));
						b.onLoad({ filter: /.*/, namespace: 'acceptance' }, (args) => ({
							loader: 'js',
							contents:
								args.path === 'clock'
									? `export const setTimeout=async ms=>{globalThis.__issue300Observer.clock+=ms;};`
									: `export class TailWindow { constructor(){this.s=globalThis.__issue300Observer;} start(){} stop(){this.s.stopped=true;} get invalid(){return this.s.invalid;} summary(){return this.s.summary();} } export const runProbe=async()=>globalThis.__issue300Observer.probe();`,
						}));
					},
				},
			],
		});
		return { module: await import(pathToFileURL(outfile).href), temp };
	})();
	return compiled;
}
test.after(async () => {
	if (compiled) await rm((await compiled).temp, { recursive: true, force: true });
});
async function run(
	t,
	{
		percentage = 10,
		pending = false,
		invalid = false,
		waiver = false,
		comparison = true,
		relativeFailure = false,
	} = {}
) {
	const { module, temp } = await observer(),
		newId = randomUUID(),
		oldId = randomUUID();
	let actualProbes = 0;
	const state = {
		clock: 1700000000000,
		invalid,
		stopped: false,
		summary: () => ({
			collectionHealthy: !invalid,
			samples: waiver && !relativeFailure ? 0 : 100,
			comparisonHealthy: comparison,
			absoluteSloHealthy: true,
			old: { count: percentage === 100 && !relativeFailure ? 0 : 100, errors: 0, p95: 10 },
			fresh: {
				count: waiver && !relativeFailure ? 0 : 100,
				errors: relativeFailure ? 20 : 0,
				p95: relativeFailure ? 5000 : 10,
			},
		}),
		probe: async () => {
			actualProbes++;
			return { requestId: randomUUID(), durationMs: 1 };
		},
	};
	const original = Date.now;
	Date.now = () => state.clock;
	globalThis.__issue300Observer = state;
	const home = await mkdtemp(path.join(temp, 'task-'));
	const platform = {
		config: { slo: { maxProbeMs: 10000 } },
		secrets: {},
		target: temp,
		async probe() {},
		async adminProbe() {},
		async query(sql) {
			if (pending) {
				state.clock += 5000;
				return [];
			}
			const ids = [...sql.matchAll(/'([a-f0-9-]{36})'/g)].map((m) => m[1]);
			return ids.map((id) => ({ id, status: 'success', charged_cost: 0, metered_cost: 0 }));
		},
	};
	const control = {
		task: { observationGeneration: 1, sampleWaiverGeneration: waiver ? 1 : undefined, deployments: {} },
		async heartbeat() {},
	};
	try {
		return {
			result: await module.observeStage({
				platform,
				component: 'proxy',
				percentage,
				oldId,
				newId,
				control,
				home,
			}),
			actualProbes,
			state,
		};
	} finally {
		Date.now = original;
		delete globalThis.__issue300Observer;
		await rm(home, { recursive: true, force: true });
	}
}

test('observation acceptance: healthy natural metrics and settled probes pass a full window', async (t) => {
	const r = await run(t);
	assert.equal(r.result.collectionHealthy, true);
	assert.ok(r.result.durationMs >= 120000);
	assert.ok(r.actualProbes >= 20);
	assert.equal(r.state.stopped, true);
});
test('observation acceptance: broken collector cannot use low-traffic waiver', async (t) => {
	await assert.rejects(run(t, { waiver: true, invalid: true }), (e) => e.code === 'OBSERVABILITY_UNRELIABLE');
});
test('observation acceptance: missing settlement stops before stage promotion', async (t) => {
	await assert.rejects(run(t, { pending: true }), (e) => e.code === 'OBSERVABILITY_UNRELIABLE');
});
test('observation acceptance: sample waiver cannot override a known relative regression', async (t) => {
	await assert.rejects(
		run(t, { waiver: true, comparison: false, relativeFailure: true }),
		(e) => e.code === 'HEALTH_FAILED'
	);
});
test('observation acceptance: 100% requalification requires 100 completed active inference probes', async (t) => {
	const r = await run(t, { percentage: 100, comparison: false });
	assert.equal(r.result.baselineRequalified, true);
	assert.ok(r.actualProbes >= 100, `Only ${r.actualProbes} completed inference probes were made`);
});
