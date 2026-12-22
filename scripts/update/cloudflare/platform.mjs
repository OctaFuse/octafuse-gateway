import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { signUpdateRequest } from '../../../packages/core/src/lib/update-control.ts';
import { assertCloudflareHistoryAppend } from '../../../packages/core/src/lib/cloudflare-release.ts';
import { catalogFingerprint, fetchUpdateArtifact, fetchUpdateCatalog, parseReleaseFile } from '../../../packages/core/src/lib/update-metadata.ts';
import {
	hash,
	deploymentEvidence,
	findUploadedVersion,
	migrationFiles,
	buildD1Plan,
	validateReleaseManifest,
	validateMigrationReport,
} from './protocol.mjs';
import { run, TOOL_ROOT } from './process.mjs';
import { runProbe } from './observation.mjs';

/** Fixed account adapter. No Worker deletion, route deployment or generic command input. */
export class CloudflarePlatform {
	constructor(config, secrets, control, home) {
		Object.assign(this, { config, secrets, control, home });
		this.target = path.join(home, 'target');
	}
	async api(route, options = {}) {
		const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.config.accountId}${route}`, {
			...options,
			headers: {
				Authorization: `Bearer ${this.secrets.token}`,
				'Content-Type': 'application/json',
				...options.headers,
			},
			redirect: 'error',
			signal: AbortSignal.timeout(30000),
		});
		const data = await r.json();
		if (!r.ok || data.success !== true) throw Error('Cloudflare operation failed or result uncertain');
		return data.result;
	}
	worker(k, suffix) {
		return `/workers/scripts/${encodeURIComponent(this.config[k + 'Worker'])}${suffix}`;
	}
	async assertRuntimeContracts(release, baseline, target) {
		if (!baseline || !['proxy', 'admin'].every((k) => /^[a-f0-9]{40}$/.test(baseline[k])) ||
			! /^[a-f0-9]{40}$/.test(target))
			throw Error('Exact baseline source evidence is required for updates');
		for (const commit of new Set(Object.values(baseline))) {
			const previous = JSON.parse(await run('git', ['show', `${commit}:release/cloudflare-update.json`], { cwd: this.target }));
			if (release.businessProtocol === 'counter-v1') {
				const source = await run('git', ['show', `${target}:packages/core/src/lib/update-business.ts`], { cwd: this.target });
				if (hash(source.replaceAll('\r\n', '\n')) !== hash((await readFile(path.join(TOOL_ROOT, 'packages/core/src/lib/update-business.ts'), 'utf8')).replaceAll('\r\n', '\n')))
					throw Error('Business lifecycle implementation changed; review and upgrade the trusted CLI before using it');
			}
			// A manually enrolled legacy baseline has no cumulative history yet.
			// Once published, history may never be removed, shortened or reclassified.
			if (release.platform === 'cloudflare') {
				const current = parseReleaseFile(JSON.parse(await readFile(path.join(this.target, 'release/cloudflare-update.json'), 'utf8')));
				if (previous.releases?.length) {
					const legacy = previous.releases[0].from !== undefined;
					const prefix = legacy ? [
						{ to: previous.releases[0].from },
						...previous.releases.map(({ to, mode }) => ({ to, mode })),
					] : parseReleaseFile(previous);
					if (prefix.length >= current.length || prefix.some((entry, index) =>
						Object.entries(entry).some(([key, value]) => value !== current[index]?.[key])))
						throw Error('Published update history changed');
				}
			} else if (release.releaseSchema !== undefined && (previous.automaticUpdate !== 'manual' || previous.releases?.length))
				assertCloudflareHistoryAppend(previous, release);
			if (release.updateProfile !== 'S0-code-only') continue;
			const diff=await run('git',['diff','--name-only',commit,target,'--','packages/core/src','packages/proxy/src','packages/admin/lib','packages/admin/app/api','packages/admin/worker.ts','packages/admin/node-server.mjs','packages/admin/open-next.config.ts','packages/admin/next.config.mjs'],{cwd:this.target});
			if(diff.trim())throw Error('Code-only release changes a shared runtime, API, session or billing contract');
		}
	}
	async checkVersions(versions, original) {
		for (const k of ['proxy', 'admin']) {
			const rows = (await this.api(this.worker(k, '/versions') + '?per_page=100')).items;
			if (
				!Array.isArray(rows) ||
				!rows.some((v) => v.id === versions[k]) ||
				!rows.some((v) => v.id === original[k].versions[0].versionId)
			)
				throw Error('Exact versions are outside the deployable window');
		}
	}
	async support(release, { capabilityFingerprint } = {}) {
		if (this.config.businessProtocol === 'counter-v1') {
			const validation = this.config.validation;
			if (!path.isAbsolute(validation?.observationReportFile ?? '')) throw Error('Trusted lifecycle validation report required');
			const proof = JSON.parse(await readFile(validation.observationReportFile, 'utf8'));
			if (hash(JSON.stringify(proof)) !== validation.observationReportHash ||
				proof.accountId !== this.config.accountId || proof.d1Id !== this.config.d1Id ||
				proof.proxyWorker !== this.config.proxyWorker || proof.adminWorker !== this.config.adminWorker ||
				!Number.isFinite(Date.parse(proof.expiresAt)) || Date.parse(proof.expiresAt) <= Date.now() ||
				proof.businessProtocol !== 'counter-v1' || proof.sharedCounterAtomic !== true ||
				proof.streamAndSettlement !== true || proof.webSocketLifecycle !== true ||
				proof.lateVersionFencing !== true || proof.peakLoadVerified !== true)
				throw Error('Real-account business lifecycle and peak-load validation is missing');
		}
		if (release.updateProfile === 'S2-offline-d1') {
			if (await this.businessBaseline() !== 'counter-v1' || !this.config.nonBillableProbeConfirmed ||
				!this.secrets.smokeKey || !this.secrets.adminProbeKey || !this.config.smokeModel ||
				!Number.isFinite(this.config.slo?.maxProbeMs) || this.config.slo.maxProbeMs <= 0 || this.config.slo.maxProbeMs > 10000)
				throw Error('Offline release requires an enrolled business baseline and fixed non-billable probes');
			return;
		}
		const v = this.config.validation;
		if (!v?.observationReportFile || !path.isAbsolute(v.observationReportFile))
			throw Error('A trusted real-account observation validation report is required');
		const report = JSON.parse(await readFile(v.observationReportFile, 'utf8'));
		if (
			hash(JSON.stringify(report)) !== v.observationReportHash ||
			report.accountId !== this.config.accountId ||
			report.d1Id !== this.config.d1Id ||
			report.proxyWorker !== this.config.proxyWorker ||
			report.adminWorker !== this.config.adminWorker ||
			!Number.isFinite(Date.parse(report.expiresAt)) ||
			Date.parse(report.expiresAt) <= Date.now() ||
			report.tailVersionAttribution !== true ||
			report.collectionCompleteness !== true ||
			report.probeAccounting !== true ||
			report.authorizedAdminProbe !== true
		)
			throw Error('Real-account observation report does not cover this deployment');
		if (
			!this.config.slo ||
			!['maxProbeMs', 'maxNaturalP95Ms', 'maxErrorRate'].every(
				(k) => Number.isFinite(this.config.slo[k]) && this.config.slo[k] > 0
			) ||
			this.config.slo.maxProbeMs > 10000 ||
			this.config.slo.maxErrorRate > 0.02
		)
			throw Error('Fixed absolute SLO is required before preparing');
		if (
			release.updateProfile === 'S1-bounded-d1' &&
			report.supportProfile !== 'S1-embeddings-single-upstream'
		)
			throw Error('S1 runtime support has not been verified');
		if (
			release.updateProfile === 'S1-bounded-d1' &&
			(report.capabilityFingerprint !== (capabilityFingerprint ?? await this.configurationFingerprint()) ||
				report.maxExecutionMs > 60000 ||
				report.maxSettlementMs > 25000 ||
				!Number.isFinite(report.maxExecutionMs) ||
				!Number.isFinite(report.maxSettlementMs))
		)
			throw Error('Current reachable capabilities do not match the bounded lifecycle validation');
		if (
			!this.config.nonBillableProbeConfirmed ||
			!this.secrets.smokeKey ||
			!this.secrets.adminProbeKey ||
			!this.config.smokeModel
		)
			throw Error('Configure isolated inference and read-only admin probe credentials');
	}
	async configurationFingerprint() {
		const evidence = {};
		for (const table of [
			'providers',
			'models',
			'model_routes',
			'model_surfaces',
			'route_pools',
			'system_config',
		]) {
			const where = table === 'system_config' ? " WHERE key < '__OCTAFUSE_UPDATE_' OR key >= '__OCTAFUSE_UPDATE`'" : '';
			const rows = await this.query(
				`SELECT * FROM ${table}${where} ORDER BY ${table === 'system_config' ? 'key' : 'id'} LIMIT 1001`
			);
			if (rows.length > 1000 || JSON.stringify(rows).length > 2000000)
				throw Error('Configuration exceeds reviewed snapshot budget');
			evidence[table] = hash(JSON.stringify(rows));
		}
		return hash(JSON.stringify(evidence));
	}
	async verifyResources(resources) {
		for (const entry of resources.files) {
			const r = await fetch(this.config.adminUrl + '/' + entry.key, {
				redirect: 'error',
				signal: AbortSignal.timeout(10000),
			});
			if (!r.ok || hash(Buffer.from(await r.arrayBuffer())) !== entry.sha256)
				throw Error('Shared static archive is missing or differs');
		}
	}
	async adminProbe(versionId) {
		const signed = this.control.task.record.installationMode === 'offline'
			? await signUpdateRequest(this.secrets.control, 'GET', '/api/admin/config', this.config.instance, '') : {};
		const r = await fetch(this.config.adminUrl + '/api/admin/config', {
			headers: {
				...signed,
				Authorization: `Bearer ${this.secrets.adminProbeKey}`,
				'Cloudflare-Workers-Version-Overrides': `${this.config.adminWorker}="${versionId}"`,
			},
			redirect: 'error',
			signal: AbortSignal.timeout(10000),
		});
		const b = await r.json();
		if (!r.ok || b.success !== true || r.headers.get('X-OctaFuse-Worker-Version') !== versionId)
			throw Error('Authorized read-only admin API probe failed');
	}
	async inferenceProbe(versionId) { return runProbe(this, versionId); }
	async deployment(k) {
		return deploymentEvidence(await this.api(this.worker(k, '/deployments')));
	}
	async settings(k) {
		return this.api(this.worker(k, '/settings'));
	}
	async snapshot() {
		const result = {};
		const configuration = await this.configurationFingerprint();
		for (const k of ['proxy', 'admin']) {
			const settings = await this.settings(k);
			const bindings = settings.bindings || [];
			if (
				bindings.some(
					(b) =>
						!['plain_text', 'secret_text', 'd1', 'assets', 'version_metadata', 'r2_bucket'].includes(b.type)
				) ||
				bindings.some((b) => b.type === 'r2_bucket' && (k !== 'admin' || b.name !== 'UPDATE_STATIC_ARCHIVE'))
			)
				throw Error('Unsupported existing Worker binding');
			const db = bindings.filter((b) => b.type === 'd1');
			if (db.length !== 1 || db[0].name !== 'DB' || db[0].id !== this.config.d1Id)
				throw Error('Actual D1 binding differs');
			if (
				k === 'admin' &&
				!bindings.some(
					(b) =>
						b.type === 'r2_bucket' &&
						b.name === 'UPDATE_STATIC_ARCHIVE' &&
						b.bucket_name === this.config.archiveBucket
				)
			)
				throw Error('Archive baseline not installed');
			const stable = structuredClone(settings);
			stable.bindings = stable.bindings
				.filter((b) => b.name !== 'OCTAFUSE_BUILD_COMMIT')
				.sort((a, b) => a.name.localeCompare(b.name));
			stable.domains = await this.api('/workers/domains').then((rows) =>
				rows.filter((r) => r.service === this.config[k + 'Worker']).sort((a, b) => a.id.localeCompare(b.id))
			);
			stable.routes = [];
			for (const zone of this.config.routeZoneIds || []) {
				const r = await fetch(`https://api.cloudflare.com/client/v4/zones/${zone}/workers/routes`, {
					headers: { Authorization: `Bearer ${this.secrets.token}` },
					redirect: 'error',
					signal: AbortSignal.timeout(10000),
				});
				const data = await r.json();
				if (!r.ok || data.success !== true || !Array.isArray(data.result))
					throw Error('Worker route inventory unavailable');
				stable.routes.push(...data.result.filter((row) => row.script === this.config[k + 'Worker']));
			}
			stable.routes.sort((a, b) => a.id.localeCompare(b.id));
			result[k] = {
				configuration,
				deployment: await this.deployment(k),
				settings: hash(JSON.stringify(stable)),
			};
		}
		return result;
	}
	async probe(k, expectedVersionId) {
		const t = this.control.task,
			pathname = k === 'admin' ? '/api/internal/update-health' : '/internal/update-health';
		const body = JSON.stringify({ updateId: t.record.updateId });
		const h = await signUpdateRequest(
			k === 'admin' ? this.secrets.control : this.secrets.probe,
			'POST',
			pathname,
			this.config.instance,
			body
		);
		if (expectedVersionId)
			h['Cloudflare-Workers-Version-Overrides'] = `${this.config[k + 'Worker']}="${expectedVersionId}"`;
		const r = await fetch(this.config[k + 'Url'] + pathname, {
			method: 'POST',
			body,
			headers: { 'Content-Type': 'application/json', ...h },
			redirect: 'error',
			signal: AbortSignal.timeout(5000),
		});
		const data = await r.json();
		if (
			!r.ok ||
			data.protocol !== 2 ||
			data.instance !== this.config.instance ||
			data.challenge !== t.challenge ||
			data.maintenance !== false ||
			!data.versionId ||
			(expectedVersionId && data.versionId !== expectedVersionId) ||
			(expectedVersionId && expectedVersionId === t.prepared?.versions[k] &&
				(data.version !== t.record.targetVersion.replace(/^v/, '') || data.commit !== t.sourceCommit))
		)
			throw Error('Actual version, database or maintenance probe failed');
		return data;
	}
	async businessHealth(k, versionId) {
		const pathname = k === 'admin' ? '/api/internal/update-business' : '/internal/update-business';
		const body = '{}';
		const r = await fetch(this.config[k + 'Url'] + pathname, {
			method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(5000),
			headers: { ...await signUpdateRequest(k === 'admin' ? this.secrets.control : this.secrets.probe,
				'POST', pathname, this.config.instance, body), ...(versionId ? {
				'Cloudflare-Workers-Version-Overrides': `${this.config[k + 'Worker']}="${versionId}"`,
			} : {}) },
		});
		const data = await r.json();
		if (!r.ok || data.protocol !== 'counter-v1' || data.enabled !== true || data.component !== k ||
			data.instance !== this.config.instance || !/^[a-f0-9-]{36}$/.test(data.versionId ?? '') ||
			(versionId && data.versionId !== versionId) || !/^[a-f0-9]{40}$/.test(data.commit ?? ''))
			throw Error('Worker does not expose the verified business lifecycle');
		return data;
	}
	async businessBaseline() {
		if (!this.config.businessProtocol) return;
		if (this.config.businessProtocol !== 'counter-v1') throw Error('Unsupported business protocol');
		for (const k of ['proxy', 'admin']) {
			const actual = await this.deployment(k);
			if (actual.versions.length !== 1 || actual.versions[0].percentage !== 100) throw Error('Baseline deployment is split');
			const proof = await this.businessHealth(k, actual.versions[0].versionId);
			if (proof.state?.phase !== 'open' || proof.state.updateId !== null ||
				proof.state.versions[proof.versionId]?.component !== k)
				throw Error('Business baseline is missing or occupied');
		}
		return 'counter-v1';
	}
	async query(sql) {
		const rows = await this.api(`/d1/database/${this.config.d1Id}/query`, {
			method: 'POST',
			body: JSON.stringify({ sql }),
		});
		if (rows?.length !== 1 || rows[0].success !== true) throw Error('D1 verification failed');
		return rows[0].results;
	}
	async history() {
		return (await this.query('SELECT name FROM d1_migrations ORDER BY id')).map((r) => r.name);
	}
	async plan() {
		return buildD1Plan(
			await migrationFiles(path.join(this.target, 'packages/core/migrations-d1')),
			await this.history()
		);
	}
	async build(task) {
		await run(
			'git',
			['clone', '--no-checkout', 'https://github.com/OctaFuse/octafuse-gateway.git', this.target],
			{ cwd: this.home }
		);
		await run('git', ['checkout', '--detach', task.sourceCommit], {
			cwd: this.target,
		});
		if ((await run('git', ['rev-parse', 'HEAD'], { cwd: this.target })).trim() !== task.sourceCommit)
			throw Error('Source commit changed');
		for (const kind of ['core', 'proxy', 'admin'])
			if (
				JSON.parse(await readFile(path.join(this.target, `packages/${kind}/package.json`), 'utf8'))
					.version !== task.record.targetVersion.slice(1)
			)
				throw Error('Application versions differ');
		// npm path is fixed by the trusted tool installation, never browser/task input.
		const npm = this.config.npmCli;
		if (!npm || !path.isAbsolute(npm)) throw Error('Configure the fixed npm CLI path');
		await run(process.execPath, [npm, 'ci'], { cwd: this.target });
		for (const pkg of ['wrangler', '@opennextjs/cloudflare']) {
			const read = async (root) =>
				JSON.parse(await readFile(path.join(root, 'node_modules', pkg, 'package.json'), 'utf8')).version;
			if ((await read(TOOL_ROOT)) !== (await read(this.target)))
				throw Error('Target tool dependency changed; upgrade the trusted CLI separately');
		}
		const env = {
			OCTAFUSE_BUILD_COMMIT: task.sourceCommit,
			D1_DATABASE_ID: this.config.d1Id,
			D1_DATABASE_NAME: this.config.d1Name,
			PROXY_WORKER_NAME: this.config.proxyWorker,
			ADMIN_WORKER_NAME: this.config.adminWorker,
		};
		await run(process.execPath, ['scripts/deploy/gen-wrangler.mjs', '--remote'], { cwd: this.target, env });
		for (const k of ['proxy', 'admin']) {
			const file = path.join(this.target, `packages/${k}/wrangler.jsonc`);
			const cfg = JSON.parse(await readFile(file, 'utf8'));
			const settings = await this.settings(k);
			const vars = Object.fromEntries(
				settings.bindings.filter((b) => b.type === 'plain_text').map((b) => [b.name, b.text])
			);
			Object.assign(cfg, this.config[k + 'Config'] || {}, {
				name: this.config[k + 'Worker'],
				keep_vars: true,
				vars: { ...vars, OCTAFUSE_BUILD_COMMIT: task.sourceCommit },
				compatibility_date: settings.compatibility_date,
				compatibility_flags: settings.compatibility_flags,
				version_metadata: { binding: 'VERSION_METADATA' },
				preview_urls: false,
				d1_databases: [
					{
						binding: 'DB',
						database_id: this.config.d1Id,
						database_name: this.config.d1Name,
					},
				],
			});
			if (k === 'admin') {
				Object.assign(cfg.vars, {
					OCTAFUSE_UPDATE_PROVIDER: 'cloudflare',
					OCTAFUSE_UPDATE_ENABLED: 'true',
					OCTAFUSE_UPDATE_CONTROL_PROTOCOL: '2',
					OCTAFUSE_UPDATE_EXECUTOR_ID: this.config.executorId,
					OCTAFUSE_UPDATE_CONFIG_REVISION: this.config.revision,
				});
				cfg.main = 'worker.ts';
				cfg.assets = {
					directory: '.open-next/assets',
					binding: 'ASSETS',
					run_worker_first: ['/_next/static/*'],
				};
				cfg.r2_buckets = [
					{
						binding: 'UPDATE_STATIC_ARCHIVE',
						bucket_name: this.config.archiveBucket,
					},
				];
			}
			await writeFile(file, JSON.stringify(cfg, null, 2), { mode: 0o600 });
		}
		if (
			(await readFile(path.join(this.target, 'packages/admin/open-next.config.ts'), 'utf8')).match(
				/^[ \t]*(incrementalCache|skewProtection)\s*:/m
			)
		)
			throw Error('Custom remote cache/skew configuration requires review');
		await run(process.execPath, [npm, 'run', 'build', '-w', '@octafuse/core'], {
			cwd: this.target,
			env,
		});
		await run(process.execPath, [npm, 'run', 'build:cf', '-w', '@octafuse/admin'], { cwd: this.target, env });
	}
	async archive() {
		const root = path.join(this.target, 'packages/admin/.open-next/assets/_next/static');
		const entries = [];
		const walk = async (dir, relative = '') => {
			for (const item of await readdir(dir, { withFileTypes: true })) {
				const rel = relative ? `${relative}/${item.name}` : item.name;
				if (item.isSymbolicLink()) throw Error('Static symlinks not supported');
				if (item.isDirectory()) await walk(path.join(dir, item.name), rel);
				else if (item.isFile()) {
					const content = await readFile(path.join(dir, item.name));
					if (content.length > 8_000_000) throw Error('Static resource exceeds upload budget');
					const key = `_next/static/${rel}`,
						digest = hash(content);
					const t = this.control.task;
					const body = JSON.stringify({
						updateId: t.record.updateId,
						executionId: this.control.executionId,
						epoch: t.execution.epoch,
						phaseRevision: t.phaseRevision,
						key,
						sha256: digest,
						base64: content.toString('base64'),
					});
					const pathname = '/api/internal/update-assets';
					const r = await fetch(this.config.adminUrl + pathname, {
						method: 'POST',
						body,
						headers: {
							'Content-Type': 'application/json',
							...(await signUpdateRequest(
								this.secrets.control,
								'POST',
								pathname,
								this.config.instance,
								body
							)),
						},
						redirect: 'error',
						signal: AbortSignal.timeout(30000),
					});
					const result = await r.json();
					if (!r.ok || result.data?.sha256 !== digest) throw Error('Immutable archive upload failed');
					entries.push({ key, sha256: digest });
				}
			}
		};
		await walk(root);
		if (!entries.length) throw Error('Static assets missing');
		if (!this.config.baselineResourcesFile || !path.isAbsolute(this.config.baselineResourcesFile))
			throw Error('Reviewed baseline static resource inventory is required');
		const baseline = JSON.parse(await readFile(this.config.baselineResourcesFile, 'utf8'));
		if (
			!Array.isArray(baseline.files) ||
			!baseline.files.length ||
			baseline.files.length > 1000 ||
			baseline.files.some(
				(e) =>
					!/^_next\/static\/[\w./-]+$/.test(e.key) || e.key.includes('..') || !/^[a-f0-9]{64}$/.test(e.sha256)
			)
		)
			throw Error('Invalid baseline static inventory');
		const merged = new Map(baseline.files.map((e) => [e.key, e]));
		for (const e of entries) {
			if (merged.has(e.key) && merged.get(e.key).sha256 !== e.sha256)
				throw Error('Static archive path collision');
			merged.set(e.key, e);
		}
		const files = [...merged.values()].sort((a, b) => a.key.localeCompare(b.key));
		if (files.length > 2000) throw Error('Resource evidence budget exceeded');
		const result = { files, digest: hash(JSON.stringify(files)) };
		await this.verifyResources(result);
		return result;
	}
	async upload(k, marker) {
		const cwd = path.join(this.target, `packages/${k}`),
			tool = k === 'admin' ? '@opennextjs/cloudflare/dist/cli/index.js' : 'wrangler/bin/wrangler.js';
		const args =
			k === 'admin' ? ['upload', '--message', marker] : ['versions', 'upload', '--message', marker];
		await run(process.execPath, [path.join(TOOL_ROOT, 'node_modules', tool), ...args], {
			cwd,
			env: {
				CLOUDFLARE_API_TOKEN: this.secrets.token,
				CLOUDFLARE_ACCOUNT_ID: this.config.accountId,
				OCTAFUSE_BUILD_COMMIT: this.control.task.sourceCommit,
			},
		});
		return findUploadedVersion(await this.api(this.worker(k, '/versions') + '?per_page=100'), marker);
	}
	async deploy(k, oldId, newId, percentage) {
		const versions =
			percentage === 100
				? [{ version_id: newId, percentage: 100 }]
				: [
						{ version_id: oldId, percentage: 100 - percentage },
						{ version_id: newId, percentage },
				  ];
		// A single write; failure remains uncertain until read-only reconciliation.
		await this.api(this.worker(k, '/deployments'), {
			method: 'POST',
			body: JSON.stringify({
				strategy: 'percentage',
				versions,
				annotations: {
					'workers/message': `octafuse:${this.control.task.record.updateId.slice(0, 12)}:${k}:${percentage}`,
				},
			}),
		});
		const d = await this.deployment(k);
		if (!d.versions.some((v) => v.versionId === newId && v.percentage === percentage))
			throw Error('Deployment outcome cannot be confirmed');
		return d;
	}
	async applyOne(file) {
		await run(
			process.execPath,
			[
				path.join(TOOL_ROOT, 'node_modules/wrangler/bin/wrangler.js'),
				'd1',
				'migrations',
				'apply',
				this.config.d1Name,
				'--remote',
				'--config',
				file,
			],
			{
				cwd: this.target,
				env: {
					CLOUDFLARE_API_TOKEN: this.secrets.token,
					CLOUDFLARE_ACCOUNT_ID: this.config.accountId,
				},
			}
		);
	}
	async catalog(task) {
		const catalog = await fetchUpdateCatalog('cloudflare', {
			origin: process.env.OCTAFUSE_UPDATE_CATALOG_ORIGIN, current: task.record.previousVersion, fresh: true,
		});
		if (catalog.latest !== task.record.targetVersion || await catalogFingerprint(catalog) !== task.record.catalogFingerprint)
			throw Error('Authorized update catalog changed');
		const artifact = await fetchUpdateArtifact('cloudflare', catalog);
		if (artifact.sourceCommit !== task.sourceCommit) throw Error('Authorized source commit changed');
		return { artifact, entries: catalog.releases };
	}
	async release(task, plan, live, catalog) {
		const manifest = JSON.parse(
			await readFile(path.join(this.target, 'release/cloudflare-update.json'), 'utf8')
		);
		if (task.record.catalogFingerprint) {
			const history = parseReleaseFile(manifest);
			const current = `v${task.record.previousVersion.replace(/^v/, '')}`;
			const start = history.findIndex((record) => record.to === current);
			if (!catalog || start < 0 || JSON.stringify(history.slice(start + 1)) !== JSON.stringify(catalog.entries) ||
				JSON.stringify(plan.files) !== JSON.stringify(catalog.artifact.files))
				throw Error('Published interval or SQL inventory differs from fixed source');
		}
		return validateReleaseManifest(catalog?.artifact ?? manifest, {
			installationMode: task.record.installationMode ?? 'online',
			legacyTask: task.record.installationMode === undefined,
			previousVersion: task.record.previousVersion,
			targetVersion: task.record.targetVersion,
			live,
			pending: plan.pendingFiles,
			catalogEntries: catalog?.entries,
		});
	}
	async checkMigrationReport(release, plan) {
		const file = JSON.parse(
			await readFile(path.join(this.target, 'release/cloudflare-migration-validation.json'), 'utf8')
		);
		// Never replace required real-account evidence with an untrusted task boolean.
		const validation = this.config.validation;
		const reportHash = hash(JSON.stringify(file));
		if (!validation || validation.remoteD1ReportHash !== reportHash || release.validationReportHash !== reportHash)
			throw Error('Remote D1 report not accepted in the trusted deployment configuration');
		const migrationSetHash = hash(JSON.stringify(plan.files.filter((f) => plan.pendingFiles.includes(f.name))));
		const mode = release.updateProfile === 'S2-offline-d1' ? 'offline' : 'online';
		const matches = (Array.isArray(file.reports) ? file.reports : [file]).filter((r) =>
			r && r.migrationSetHash === migrationSetHash && (r.mode ?? 'online') === mode);
		if ((file.reports && (!Array.isArray(file.reports) || file.reports.length > 32)) || matches.length !== 1)
			throw Error('Exactly one reviewed migration report for this mode and original D1 plan is required');
		const report = matches[0];
		const scaleRows = await this.query('PRAGMA page_count');
		const pageRows = await this.query('PRAGMA page_size');
		const scale = Number(Object.values(scaleRows[0] || {})[0]) * Number(Object.values(pageRows[0] || {})[0]);
		if (release.updateProfile === 'S2-offline-d1') {
			if (report.mode !== 'offline' ||
				report.accountId !== this.config.accountId || report.d1Id !== this.config.d1Id ||
				report.migrationSetHash !== hash(JSON.stringify(plan.files.filter((f) => plan.pendingFiles.includes(f.name)))) ||
				!Number.isFinite(scale) || !Number.isFinite(report.maxBytes) || scale > report.maxBytes ||
				!Number.isFinite(Date.parse(report.validatedAt)) || Date.parse(report.validatedAt) > Date.now() ||
				!Number.isFinite(Date.parse(report.expiresAt)) || Date.parse(report.expiresAt) <= Date.now() ||
				Date.parse(report.expiresAt) - Date.parse(report.validatedAt) > 7 * 86400000 ||
				report.sqlHistoryAtomic !== true || report.controlPlaneCompatible !== true || report.dataChecks !== true || plan.pendingFiles.length > 48)
				throw Error('OFFLINE_MIGRATION_VALIDATION_REQUIRED');
			return;
		}
		validateMigrationReport(report, { ...release, validationReportHash: hash(JSON.stringify(report)) }, plan, {
			scale,
			load: validation.currentMaxWriteQps,
			remoteVerified: true,
		});
	}
}
