import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { cloudflareUpgradeMode } from '../../../packages/core/src/lib/cloudflare-release.ts';
import { releaseMode } from '../../../packages/core/src/lib/update-metadata.ts';
export const hash = (value) => createHash('sha256').update(value).digest('hex');
export const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export function validateDeployment(value) {
	if (
		!value ||
		value.protocol !== 2 ||
		(value.businessProtocol !== undefined && value.businessProtocol !== 'counter-v1') ||
		!/^\w[\w-]{0,39}$/.test(value.instance) ||
		!/^\w[\w-]{0,63}$/.test(value.executorId) ||
		!/^[a-f0-9]{32}$/.test(value.accountId) ||
		!UUID.test(value.d1Id) ||
		!/^[\w-]{1,63}$/.test(value.d1Name) ||
		!/^[\w-]{1,63}$/.test(value.proxyWorker) ||
		!/^[\w-]{1,63}$/.test(value.adminWorker) ||
		value.adminWorker === value.proxyWorker ||
		!value.revision ||
		!path.isAbsolute(value.stateDir) ||
		!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(value.archiveBucket || '')
	)
		throw Error('Invalid fixed CLI deployment configuration');
	for (const key of ['adminUrl', 'proxyUrl']) {
		const u = new URL(value[key]);
		if (u.protocol !== 'https:' || u.username || u.password || u.pathname !== '/' || u.search || u.hash)
			throw Error('Fixed HTTPS origins required');
	}
	for (const key of ['proxyConfig', 'adminConfig']) {
		const cfg = value[key] ?? {};
		if (
			Object.keys(cfg).some(
				(k) =>
					![
						'vars',
						'compatibility_date',
						'compatibility_flags',
						'observability',
						'limits',
						'placement',
					].includes(k)
			)
		)
			throw Error('Unsupported configuration override');
		if (
			cfg.vars &&
			Object.entries(cfg.vars).some(([k, v]) => /SECRET|TOKEN|PASSWORD/i.test(k) || typeof v !== 'string')
		)
			throw Error('Secrets cannot enter vars');
	}
	if (
		!Array.isArray(value.routeZoneIds) ||
		value.routeZoneIds.some((id) => !/^[a-f0-9]{32}$/.test(id)) ||
		value.routeZoneIds.length > 16
	)
		throw Error('Explicit route zone inventory required (empty for workers.dev only)');
	return value;
}
export function validateReleaseManifest(
	value,
	{ previousVersion, targetVersion, live = [], pending = [], legacyTask = false, installationMode = 'online', catalogEntries } = {}
) {
	if (catalogEntries) {
		if (value?.platform !== 'cloudflare' || value.version !== targetVersion ||
			catalogEntries.at(-1)?.to !== targetVersion || releaseMode(catalogEntries) !== installationMode)
			throw Error('Catalog release mode differs from the authorized task');
	} else if (legacyTask && value?.releaseSchema === undefined) {
		if (!value?.fromVersions?.includes(previousVersion)) throw Error('Legacy source version is not reviewed');
	} else if (cloudflareUpgradeMode(value, `v${previousVersion.replace(/^v/, '')}`, targetVersion) !== installationMode)
		throw Error('Cumulative release mode differs from the authorized task');
	if (installationMode === 'offline') {
		if (value?.controlProtocol !== 2 || value.automaticUpdate !== 'allowed' ||
			(value.updateProfile !== 'S2-offline-d1' && value.offlineUpdateAllowed !== true) ||
			value.businessProtocol !== 'counter-v1' || (value.version ?? value.targetVersion) !== targetVersion ||
			value.order?.join(',') !== 'proxy,admin' ||
			!['manual-only', 'backward-compatible'].includes(value.rollbackCompatibility) ||
			pending.length > 48 || live.some((v) => v.contract === 'unknown-legacy'))
			throw Error('Reviewed offline manifest, enrolled baseline and bounded migration plan required');
		return { ...value, updateProfile: 'S2-offline-d1' };
	}
	if (
		value?.controlProtocol !== 2 ||
		value.automaticUpdate !== 'allowed' ||
		!['S0-code-only', 'S1-bounded-d1'].includes(value.updateProfile) ||
		(value.version ?? value.targetVersion) !== targetVersion ||
		value.order?.join(',') !== 'proxy,admin' ||
		value.rollbackCompatibility !== 'backward-compatible' ||
		!live.every(
			(v) =>
				(value.updateProfile==='S0-code-only'&&v.contract==='unknown-legacy'&&value.noDataContractChange===true&&value.unchangedRuntimeContracts===true) ||
				v.contract === targetVersion ||
				value.dataCompatibility?.includes(v.versionId) ||
				value.dataCompatibility?.includes(v.contract)
		)
	)
		throw Error('Release not reviewed for all potentially active versions');
	if (
		value.updateProfile === 'S0-code-only' &&
		(pending.length || value.noDataContractChange !== true || value.unchangedRuntimeContracts !== true)
	)
		throw Error('Code-only profile cannot migrate or change runtime contracts');
	if (
		value.updateProfile === 'S1-bounded-d1' &&
		(value.d1Compatibility !== 'backward-compatible' || !value.validationReportHash || live.some(v=>v.contract==='unknown-legacy') ||
			(!legacyTask && value.businessProtocol !== 'counter-v1'))
	)
		throw Error('Migration validation report required');
	return value;
}
export async function migrationFiles(directory) {
	const entries = await readdir(directory, { withFileTypes: true });
	const names = entries
		.filter((e) => e.isFile() && /^\d+_[\w.-]+\.sql$/.test(e.name))
		.map((e) => e.name)
		.sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
	if (
		!names.length ||
		entries.some((e) => e.isDirectory() || (e.name.endsWith('.sql') && !names.includes(e.name))) ||
		new Set(names.map((n) => parseInt(n))).size !== names.length
	)
		throw Error('Unsupported migration chain');
	return Promise.all(
		names.map(async (name) => ({ name, sha256: hash(await readFile(path.join(directory, name))) }))
	);
}
export function buildD1Plan(files, history) {
	if (
		!Array.isArray(history) ||
		history.some((n) => typeof n !== 'string') ||
		new Set(history).size !== history.length
	)
		throw Error('Invalid migration history');
	const known = files.map((f) => f.name),
		applied = new Set(history);
	if (history.some((n) => !known.includes(n))) throw Error('Database is ahead of target');
	let missing = false;
	for (const n of known) {
		if (!applied.has(n)) missing = true;
		else if (missing) throw Error('History not a target prefix');
	}
	return {
		files,
		history: [...history].sort(),
		pendingFiles: known.filter((n) => !applied.has(n)),
		planFingerprint: hash(JSON.stringify({ files, history: [...history].sort() })),
	};
}
export function deploymentEvidence(result) {
	const d = result.deployments?.[0];
	if (
		!d?.id ||
		!UUID.test(d.id) ||
		!Array.isArray(d.versions) ||
		d.versions.length < 1 ||
		d.versions.length > 2
	)
		throw Error('Invalid deployment');
	const versions = d.versions
		.map((v) => ({ versionId: v.version_id, percentage: v.percentage }))
		.sort((a, b) => a.versionId.localeCompare(b.versionId));
	if (
		new Set(versions.map((v) => v.versionId)).size !== versions.length ||
		versions.some(
			(v) =>
				!UUID.test(v.versionId) || !Number.isFinite(v.percentage) || v.percentage < 0 || v.percentage > 100
		) ||
		Math.abs(versions.reduce((n, v) => n + v.percentage, 0) - 100) > 0.00001
	)
		throw Error('Invalid version allocation');
	return { id: d.id, versions };
}
export function findUploadedVersion(result, marker) {
	const rows = result.items?.filter((v) => v.annotations?.['workers/message'] === marker);
	if (rows?.length !== 1 || !UUID.test(rows[0].id))
		throw Error('Uploaded version is not uniquely identified');
	return rows[0].id;
}
export function validateMigrationReport(
	report,
	release,
	plan,
	{ scale, load, now = Date.now(), remoteVerified = false } = {}
) {
	if (
		!report ||
		!['maxBlockingMs', 'p95IncreaseMs', 'p99IncreaseMs', 'maxBytes', 'maxWriteQps', 'businessErrors'].every(
			(k) => Number.isFinite(report[k]) && report[k] >= 0
		) ||
		!Number.isFinite(Date.parse(report.validatedAt)) ||
		!Number.isFinite(Date.parse(report.expiresAt)) ||
		Date.parse(report.validatedAt) > now ||
		!remoteVerified ||
		hash(JSON.stringify(report)) !== release.validationReportHash ||
		report.migrationSetHash !==
			hash(JSON.stringify(plan.files.filter((f) => plan.pendingFiles.includes(f.name)))) ||
		Date.parse(report.expiresAt) <= now ||
		Date.parse(report.expiresAt) - Date.parse(report.validatedAt) > 7 * 86400000 ||
		report.maxBlockingMs > 100 ||
		report.p95IncreaseMs > 100 ||
		report.p99IncreaseMs > 250 ||
		report.businessErrors !== 0 ||
		report.sqlHistoryAtomic !== true ||
		report.controlPlaneCompatible !== true ||
		report.concurrentAccounting !== true ||
		scale > report.maxBytes ||
		load > report.maxWriteQps ||
		!Number.isFinite(scale) ||
		!Number.isFinite(load) ||
		plan.pendingFiles.length > 16
	)
		throw Error('MIGRATION_VALIDATION_REQUIRED');
}
