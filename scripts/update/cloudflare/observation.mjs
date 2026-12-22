import { spawn } from 'node:child_process';
import { signUpdateRequest } from '../../../packages/core/src/lib/update-control.ts';
import path from 'node:path';
import { processEnvironment, TOOL_ROOT } from './process.mjs';

/** Wrangler emits pretty-printed JSON, not JSONL. Bound input without retaining request content. */
export class JsonObjects {
	constructor(accept) {
		this.accept = accept;
		this.buffer = '';
		this.depth = 0;
		this.string = false;
		this.escape = false;
	}
	push(chunk) {
		for (const c of String(chunk)) {
			if (!this.depth) {
				if (/\s/.test(c)) continue;
				if (c !== '{') throw Error('Unexpected Tail output');
				this.depth = 1;
				this.buffer = '{';
				continue;
			}
			this.buffer += c;
			if (this.buffer.length > 2000000) throw Error('Tail event exceeds budget');
			if (this.string) {
				if (this.escape) this.escape = false;
				else if (c === '\\') this.escape = true;
				else if (c === '"') this.string = false;
			} else if (c === '"') this.string = true;
			else if (c === '{' || c === '[') this.depth++;
			else if (c === '}' || c === ']') this.depth--;
			if (!this.depth) {
				this.accept(JSON.parse(this.buffer));
				this.buffer = '';
			}
		}
	}
}
export const statistics = (rows) => ({
	count: rows.length,
	errors: rows.filter((r) => r.error).length,
	p95: [...rows].sort((a, b) => a.duration - b.duration)[Math.ceil(rows.length * 0.95) - 1]?.duration ?? null,
});
export function comparison(old, fresh) {
	return (
		old.count >= 100 &&
		fresh.count >= 100 &&
		!(fresh.p95 > old.p95 * 2 && fresh.p95 > old.p95 + 500) &&
		!(fresh.errors / fresh.count - old.errors / old.count > 0.02 && fresh.errors >= 3)
	);
}
/** Only sanitized outcome statistics survive; missing version/timing/completeness is unknown. */
export class TailWindow {
	constructor(config, secrets, target) {
		Object.assign(this, { config, secrets, target });
		this.samples = new Map();
		this.invalid = false;
		this.children = [];
		this.seen = new Map();
	}
	start() {
		for (const kind of ['proxy', 'admin']) {
			const child = spawn(
				process.execPath,
				[
					path.join(TOOL_ROOT, 'node_modules/wrangler/bin/wrangler.js'),
					'tail',
					this.config[kind + 'Worker'],
					'--format',
					'json',
					'--sampling-rate',
					'1',
				],
				{
					cwd: this.target,
					windowsHide: true,
					env: processEnvironment({
						CLOUDFLARE_API_TOKEN: this.secrets.token,
						CLOUDFLARE_ACCOUNT_ID: this.config.accountId,
					}),
					stdio: ['ignore', 'pipe', 'pipe'],
				}
			);
			this.children.push(child);
			child.stderr.on('data', (chunk) => {
				if (/sampl|drop|disconnect|error|limit|truncat/i.test(String(chunk))) this.invalid = true;
			});
			child.on('error', () => {
				this.invalid = true;
			});
			child.on('close', () => {
				this.invalid = true;
			});
			const parser = new JsonObjects((event) => this.accept(kind, event));
			child.stdout.on('data', (chunk) => {
				try {
					parser.push(chunk);
				} catch {
					this.invalid = true;
				}
			});
		}
	}
	accept(kind, event) {
		if (
			event.truncated ||
			event.sampled ||
			event.outcome === 'exceededCpu' ||
			event.outcome === 'exceededMemory'
		)
			this.invalid = true;
		const version = event.scriptVersion?.id ?? event.script_version?.id;
		if (!version || !Number.isFinite(event.wallTime) || event.wallTime < 0) {
			this.invalid = true;
			return;
		}
		this.seen.set(kind, Date.now());
		let pathname;
		try {
			pathname = new URL(event.event?.request?.url).pathname;
		} catch {
			this.invalid = true;
			return;
		}
		const cohort = this.config.cohorts?.[kind];
		if (!cohort || pathname !== cohort) return;
		// Directed version probes are not samples of the platform's natural traffic split.
		// Missing headers make that distinction unverifiable, so fail collection closed.
		const headers = event.event?.request?.headers;
		if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
			this.invalid = true;
			return;
		}
		if (Object.keys(headers).some((name) => name.toLowerCase() === 'cloudflare-workers-version-overrides'))
			return;
		const status = event.event?.response?.status;
		if (!Number.isInteger(status) || status < 100 || status > 599) {
			this.invalid = true;
			return;
		}
		const key = `${kind}:${version}`,
			rows = this.samples.get(key) || [];
		if (rows.length >= 10000) {
			this.invalid = true;
			return;
		}
		rows.push({
			duration: event.wallTime,
			error: event.outcome !== 'ok' || status >= 500,
		});
		this.samples.set(key, rows);
	}
	summary(kind, oldId, newId, baseline) {
		const old = baseline || statistics(this.samples.get(`${kind}:${oldId}`) || []),
			fresh = statistics(this.samples.get(`${kind}:${newId}`) || []);
		const collectionHealthy =
			!this.invalid && ['proxy', 'admin'].every((k) => Date.now() - (this.seen.get(k) || 0) < 15000);
		const absoluteSloHealthy =
			fresh.count === 0 ||
			(fresh.p95 <= this.config.slo.maxNaturalP95Ms &&
				fresh.errors / fresh.count <= this.config.slo.maxErrorRate);
		return {
			collectionHealthy,
			samples: fresh.count,
			comparisonHealthy: comparison(old, fresh),
			absoluteSloHealthy,
			old,
			fresh,
		};
	}
	stop() {
		for (const child of this.children) child.kill();
	}
}
export async function runProbe(platform, versionId, { now = Date.now } = {}) {
	const cfg = platform.config;
	if (cfg.nonBillableProbeConfirmed !== true || !cfg.smokeModel || !platform.secrets.smokeKey)
		throw Error('Configure an explicit isolated non-billable smoke key/model');
	const start = now();
	const payload = JSON.stringify({ model: cfg.smokeModel, input: 'octafuse-update-probe' });
	const signed = platform.control?.task?.record.installationMode === 'offline'
		? await signUpdateRequest(platform.secrets.probe, 'POST', '/v1/embeddings', cfg.instance, payload) : {};
	const r = await fetch(cfg.proxyUrl + '/v1/embeddings', {
		method: 'POST',
		body: payload,
		headers: {
			...signed,
			'Content-Type': 'application/json',
			Authorization: `Bearer ${platform.secrets.smokeKey}`,
			'Cloudflare-Workers-Version-Overrides': `${cfg.proxyWorker}="${versionId}"`,
		},
		redirect: 'error',
		signal: AbortSignal.timeout(cfg.slo.maxProbeMs),
	});
	const body = await r.json();
	if (!r.ok || r.headers.get('X-OctaFuse-Worker-Version')!==versionId || !Array.isArray(body.data) || !body.data[0]?.embedding)
		throw Error('Authorized inference smoke failed');
	return { durationMs: now() - start, requestId: r.headers.get('X-OctaFuse-Request-Id') };
}
