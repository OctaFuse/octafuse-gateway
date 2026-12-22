import type { D1Database, D1DatabaseSession } from '@cloudflare/workers-types';
import {
	UPDATE_CONTROL_KEY,
	UPDATE_CONTROL_V2_KEY,
	UPDATE_HEARTBEAT_KEY,
} from '@octafuse/core/lib/update-control';
import { UpdateError } from './types';
import type { CloudflareControl } from './cloudflare-gradual-types';
import { cleanSafeHistory, stateBytes as bytes, UPDATE_CAPACITY } from './cloudflare-capacity';
import { UPDATE_BUSINESS_KEY, type BusinessState } from '@octafuse/core/lib/update-business';
export type { CloudflareTask, CloudflareControl } from './cloudflare-gradual-types';

export interface BusinessTransition {
	from: BusinessState['phase'] | null;
	owner: string | null;
	patch: Partial<BusinessState>;
	idle?: 'all' | 'config';
	replaceVersions?: boolean;
}

/** One envelope atomically owns task, execution, receipts and cross-task compatibility. */
export class CloudflareUpdateStore {
	readonly db: D1Database | D1DatabaseSession;
	constructor(db: D1Database, readonly instance?: string) {
		this.db = db.withSession ? db.withSession('first-primary') : db;
	}
	async assertLegacyIdle() {
		const row = await this.db
			.prepare('SELECT value FROM system_config WHERE key=?')
			.bind(UPDATE_CONTROL_KEY)
			.first<{ value: string }>();
		if (!row) return;
		let c;
		try {
			c = JSON.parse(row.value);
		} catch {
			throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Legacy update state is corrupt.');
		}
		if (c.protocol !== 1 || !Object.hasOwn(c, 'active'))
			throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Unknown legacy update protocol.');
		if (c.active)
			throw new UpdateError(
				409,
				'UPDATE_LEGACY_ACTIVE',
				'Resolve the legacy execution before using the CLI.',
				c.active.id
			);
	}
	async load(): Promise<{ raw: string | null; value: CloudflareControl }> {
		await this.assertLegacyIdle();
		const row = await this.db
			.prepare('SELECT value FROM system_config WHERE key=?')
			.bind(UPDATE_CONTROL_V2_KEY)
			.first<{ value: string }>();
		if (!row)
			return {
				raw: null,
				value: {
					protocol: 2,
					instance: this.instance || '',
					revision: 0,
					latest: null,
					active: null,
					tasks: {},
					live: [],
				},
			};
		try {
			const c = JSON.parse(row.value) as CloudflareControl;
			if (
				c.protocol !== 2 ||
				!c.tasks ||
				!Array.isArray(c.live) ||
				!Number.isSafeInteger(c.revision) ||
				(this.instance && c.instance && c.instance !== this.instance)
			)
				throw Error();
			if (!c.instance && this.instance) {
				if (c.active || Object.keys(c.tasks).length) throw Error();
				c.instance = this.instance;
			}
			return { raw: row.value, value: c };
		} catch {
			throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Cloudflare control state cannot be verified.');
		}
	}
	async mutate<T>(
		change: (control: CloudflareControl) => T,
		maintenance?: { expected?: string | null; value: string },
		expectedMaintenance?: string,
		business?: BusinessTransition
	): Promise<T> {
		const snapshot = await this.load();
		const result = change(snapshot.value);
		snapshot.value.revision++;
		const c = snapshot.value;
		cleanSafeHistory(c);
		if (Object.keys(c.tasks).length > UPDATE_CAPACITY.tasks || c.live.length > UPDATE_CAPACITY.live || bytes(c.live) > UPDATE_CAPACITY.liveBytes)
			throw new UpdateError(
				409,
				'UPDATE_STATE_FULL',
				'Retained compatibility or task evidence requires review.'
			);
		// Reserve the full active slot, including confirmation and online recovery.
		for (const t of Object.values(c.tasks)) {
			if (bytes(t) > UPDATE_CAPACITY.taskBytes)
				throw new UpdateError(
					409,
					'UPDATE_STATE_FULL',
					'Task state budget exhausted; no platform operation may be submitted.'
				);
		}
		// Live compatibility is accounted separately, but in the same CAS for atomic finalization.
		const used = bytes({ ...c, live: [] }),
			activeBytes = c.active ? bytes(c.tasks[c.active.id]) : 0;
		if (used > UPDATE_CAPACITY.envelopeBytes || (c.active && used - activeBytes + UPDATE_CAPACITY.taskBytes > UPDATE_CAPACITY.envelopeBytes))
			throw new UpdateError(
				409,
				'UPDATE_STATE_FULL',
				'Archive resolved task evidence before starting another operation.'
			);
		const next = JSON.stringify(c);
		let statement =
			snapshot.raw === null
				? this.db
						.prepare('INSERT INTO system_config(key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING')
						.bind(UPDATE_CONTROL_V2_KEY, next)
				: this.db
						.prepare("UPDATE system_config SET value=?,updated_at=datetime('now') WHERE key=? AND value=?")
						.bind(next, UPDATE_CONTROL_V2_KEY, snapshot.raw);
		let response;
		if (expectedMaintenance !== undefined) {
			statement =
				snapshot.raw === null
					? this.db
							.prepare(
								"INSERT INTO system_config(key,value) SELECT ?,? WHERE (SELECT value FROM system_config WHERE key='MAINTENANCE_MODE') IS ? ON CONFLICT(key) DO NOTHING"
							)
							.bind(UPDATE_CONTROL_V2_KEY, next, expectedMaintenance)
					: this.db
							.prepare(
								"UPDATE system_config SET value=? WHERE key=? AND value=? AND (SELECT value FROM system_config WHERE key='MAINTENANCE_MODE') IS ?"
							)
							.bind(next, UPDATE_CONTROL_V2_KEY, snapshot.raw, expectedMaintenance);
		}
		if (maintenance) {
			if (snapshot.raw === null)
				throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Initialize control state before maintenance.');
			statement = this.db
				.prepare(
					"UPDATE system_config SET value=?,updated_at=datetime('now') WHERE key=? AND value=? AND (SELECT value FROM system_config WHERE key='MAINTENANCE_MODE') IS ?"
				)
				.bind(next, UPDATE_CONTROL_V2_KEY, snapshot.raw, maintenance.expected ?? null);
			const write = this.db
				.prepare(
					"INSERT INTO system_config(key,value) SELECT 'MAINTENANCE_MODE',? WHERE EXISTS(SELECT 1 FROM system_config WHERE key=? AND value=?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')"
				)
				.bind(maintenance.value, UPDATE_CONTROL_V2_KEY, next);
			response = (await this.db.batch([statement, write]))[0];
		} else if (business) {
			// Counters remain hot while closing admission. Compare phase/owner, never a
			// stale count snapshot; patching and the task CAS commit in one D1 batch.
			const guards = ['(SELECT value FROM system_config WHERE key=?) IS ?'];
			const args: unknown[] = [UPDATE_CONTROL_V2_KEY, snapshot.raw];
			if (expectedMaintenance !== undefined) {
				guards.push("(SELECT value FROM system_config WHERE key='MAINTENANCE_MODE') IS ?");
				args.push(expectedMaintenance);
			}
			if (business.from === null) {
				guards.push('NOT EXISTS(SELECT 1 FROM system_config WHERE key=?)'); args.push(UPDATE_BUSINESS_KEY);
			} else {
				let condition = "key=? AND json_valid(value) AND json_extract(value,'$.protocol')=1 AND json_extract(value,'$.instance')=? AND json_extract(value,'$.phase')=? AND json_extract(value,'$.updateId') IS ?";
				args.push(UPDATE_BUSINESS_KEY, c.instance, business.from, business.owner);
				if (business.idle) condition += ` AND NOT EXISTS(SELECT 1 FROM json_each(value,'$.versions') WHERE json_extract(json_each.value,'$.${business.idle === 'all' ? 'active' : 'configActive'}')<>0)`;
				for (const id of Object.keys(business.patch.versions ?? {})) {
					if (!business.replaceVersions) {
						condition += ' AND json_type(value,?) IS NULL'; args.push(`$.versions."${id}"`);
					}
				}
				guards.push(`EXISTS(SELECT 1 FROM system_config WHERE ${condition})`);
			}
			statement = this.db.prepare(`INSERT INTO system_config(key,value) SELECT ?,? WHERE ${guards.join(' AND ')} ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=datetime('now')`)
				.bind(UPDATE_CONTROL_V2_KEY, next, ...args);
			const patch = JSON.stringify({ ...business.patch, updateId: Object.hasOwn(business.patch, 'updateId')
				? business.patch.updateId : business.owner });
			const write = business.from === null
				? this.db.prepare('INSERT INTO system_config(key,value) SELECT ?,? WHERE EXISTS(SELECT 1 FROM system_config WHERE key=? AND value=?)')
					.bind(UPDATE_BUSINESS_KEY, patch, UPDATE_CONTROL_V2_KEY, next)
				: this.db.prepare(`UPDATE system_config SET value=json_set(json_patch(value,?), '$.updateId', json_extract(?,'$.updateId')${business.replaceVersions
					? ", '$.versions', json(?)" : ''}) WHERE key=? AND EXISTS(SELECT 1 FROM system_config WHERE key=? AND value=?)`)
					.bind(patch, patch, ...(business.replaceVersions ? [JSON.stringify(business.patch.versions)] : []), UPDATE_BUSINESS_KEY, UPDATE_CONTROL_V2_KEY, next);
			response = (await this.db.batch([statement, write]))[0];
		} else response = await statement.run();
		if (!response.meta.changes)
			throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'State changed; query the original operation.');
		return result;
	}
	async maintenanceRaw() {
		return (
			(
				await this.db
					.prepare("SELECT value FROM system_config WHERE key='MAINTENANCE_MODE'")
					.first<{ value: string }>()
			)?.value ?? null
		);
	}
	async writeMaintenance(value: string) {
		if ((await this.load()).raw === null) await this.mutate(() => undefined);
		const expected = await this.maintenanceRaw();
		await this.mutate(
			(c) => {
				if (c.active)
					throw new UpdateError(
						409,
						'UPDATE_OWNS_MAINTENANCE',
						'Resolve the active update before maintenance.',
						c.active.id
					);
			},
			{ expected, value }
		);
	}
	async heartbeat(value: {
		executorId: string;
		businessProtocol?: string;
		executionId?: string;
		epoch?: string;
		sequence: number;
		at: string;
	}) {
		const row = await this.db
			.prepare('SELECT value FROM system_config WHERE key=?')
			.bind(UPDATE_HEARTBEAT_KEY)
			.first<{ value: string }>();
		if (row) {
			let old;
			try {
				old = JSON.parse(row.value);
			} catch {
				throw new UpdateError(409, 'UPDATE_RESULT_UNKNOWN', 'Heartbeat state corrupt.');
			}
			if (
				old.executorId === value.executorId &&
				old.executionId === value.executionId &&
				old.sequence >= value.sequence
			)
				return;
		}
		const next = JSON.stringify(value);
		const result = row
			? await this.db
					.prepare('UPDATE system_config SET value=? WHERE key=? AND value=?')
					.bind(next, UPDATE_HEARTBEAT_KEY, row.value)
					.run()
			: await this.db
					.prepare('INSERT INTO system_config(key,value) VALUES (?,?) ON CONFLICT(key) DO NOTHING')
					.bind(UPDATE_HEARTBEAT_KEY, next)
					.run();
		if (!result.meta.changes) throw new UpdateError(409, 'UPDATE_WRITE_CONFLICT', 'Heartbeat changed.');
	}
	async online(executorId: string, businessProtocol?: string) {
		const row = await this.db
			.prepare('SELECT value FROM system_config WHERE key=?')
			.bind(UPDATE_HEARTBEAT_KEY)
			.first<{ value: string }>();
		if (!row) return false;
		try {
			const h = JSON.parse(row.value);
			return (
				h.executorId === executorId &&
				(!businessProtocol || h.businessProtocol === businessProtocol) &&
				Date.now() - Date.parse(h.at) >= 0 &&
				Date.now() - Date.parse(h.at) < 90000
			);
		} catch {
			return false;
		}
	}
}
