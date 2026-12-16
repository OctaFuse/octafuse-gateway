import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types';
import { UPDATE_CONTROL_KEY } from '@octafuse/core/lib/update-control';
import { UpdateError, type UpdateRecord, type InstallRequest } from './types';

export interface CloudflarePrepared {
	controlProtocol: 1; sourceCommit: string; configFingerprint: string;
	proxyVersionId: string; adminVersionId: string; proxyDeploymentId: string; adminDeploymentId: string;
	planFingerprint: string; artifactId: string; artifactDigest: string;
	preparedAt: string; expiresAt: string;
}
export interface CloudflareTask {
	record: UpdateRecord; sourceCommit: string; configFingerprint: string; controllerSha: string;
	prepared?: CloudflarePrepared; confirmation?: InstallRequest; maintenanceSnapshot?: string;
	run?: { id: string; attempt: string; epoch: string };
	revision: number; lastMessage?: { id: string; digest: string }; challenge?: string;
}
export interface CloudflareControl {
	protocol: 1; instance: string; revision: number; latest: string | null;
	active: { id: string; mode: 'prepare' | 'install' } | null;
	tasks: Record<string, CloudflareTask>;
}
/** One bounded envelope means task and occupancy always share a single CAS. No partial task/lock commits. */
export class CloudflareUpdateStore {
	readonly db: D1Database | D1DatabaseSession;
	constructor(db: D1Database, readonly instance?: string) { this.db = db.withSession ? db.withSession('first-primary') : db; }
	async load(): Promise<{ raw: string | null; value: CloudflareControl }> {
		const row = await this.db.prepare('SELECT value FROM system_config WHERE key = ?').bind(UPDATE_CONTROL_KEY).first<{ value: string }>();
		if (!row) return { raw: null, value: { protocol: 1, instance: this.instance || '', revision: 0, latest: null, active: null, tasks: {} } };
		try {
			const value = JSON.parse(row.value) as CloudflareControl;
			if (value.protocol !== 1 || !value.tasks || (this.instance && value.instance && value.instance !== this.instance) || !Number.isInteger(value.revision)) throw new Error();
			if (!value.instance && this.instance) { if (value.active || Object.keys(value.tasks).length) throw new Error(); value.instance = this.instance; }
			return { raw: row.value, value };
		} catch { throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Cloudflare update control record cannot be verified.'); }
	}
	async mutate<T>(change: (control: CloudflareControl) => T, maintenance?: { expected?: string | null; value: string }): Promise<T> {
		const snapshot = await this.load();
		const result = change(snapshot.value);
		snapshot.value.revision++;
		const next = JSON.stringify(snapshot.value);
		if (next.length > 96_000) throw new UpdateError(409, 'UPDATE_STATE_FULL', 'Retained update state requires operator review.');
		let statement = snapshot.raw === null
			? this.db.prepare('INSERT INTO system_config (key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING').bind(UPDATE_CONTROL_KEY, next)
			: this.db.prepare('UPDATE system_config SET value=?, updated_at=datetime(\'now\') WHERE key=? AND value=?').bind(next, UPDATE_CONTROL_KEY, snapshot.raw);
		let response;
		if (maintenance) {
			// Same transaction, with both occupancy revision and optional maintenance snapshot in the predicate.
			if (snapshot.raw === null) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Reload maintenance before changing it.');
			if (maintenance.expected !== undefined) statement = this.db.prepare(`UPDATE system_config SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND (SELECT value FROM system_config WHERE key='MAINTENANCE_MODE') IS ?`).bind(next, UPDATE_CONTROL_KEY, snapshot.raw, maintenance.expected);
			const write = this.db.prepare(`INSERT INTO system_config (key,value) SELECT ?,? WHERE EXISTS (SELECT 1 FROM system_config WHERE key=? AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`).bind('MAINTENANCE_MODE', maintenance.value, UPDATE_CONTROL_KEY, next);
			const responses = await this.db.batch([statement, write]);
			response = responses[0];
		} else response = await statement.run();
		if (!response.meta.changes) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Update state changed. Query the original operation.');
		return result;
	}
	async maintenanceRaw() { return (await this.db.prepare('SELECT value FROM system_config WHERE key=\'MAINTENANCE_MODE\'').first<{ value: string }>())?.value ?? null; }
	/** Ordinary operator writes share the same atomic occupancy check as update callbacks. */
	async writeMaintenance(value: string): Promise<void> {
		if ((await this.load()).raw === null) await this.mutate(() => undefined);
		const expected = await this.maintenanceRaw();
		await this.mutate(control => {
			if (control.active) throw new UpdateError(409, 'UPDATE_OWNS_MAINTENANCE', 'An active update controls maintenance.', control.active.id);
		}, { expected, value });
	}
}
