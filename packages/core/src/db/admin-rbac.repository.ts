import type { RowDataPacket } from 'mysql2/promise';
import { toMySqlDateTime } from './mysql/mysql2-compat';
import type { GatewayDatabaseClient } from '../storage/database-client';

type Value = string | number | boolean | null;
type Statement = { text: string; values: Value[] };
function statement(text: string, ...values: Value[]): Statement { return { text, values }; }
type Read = <T extends object>(query: Statement) => Promise<T[]>;

export const RBAC_WRITE_CONFLICT = 'admin_rbac_revision_guard';

export type AdminRole = {
	id: string; role_key: string; name: string; is_builtin: boolean; can_manage_rbac: boolean;
	status: 'active' | 'disabled'; version: number; permissions: string[]; member_count: number;
};
export type AdminEmployee = {
	id: string; username: string; display_name: string | null; role_id: string;
	status: 'active' | 'disabled'; version: number;
};
export type AdminEmployeeSnapshot = { employee: AdminEmployee; role: AdminRole | null; passwordHash: string };
export type AdminRbacAudit = {
	id: string; actor_id: string; action: string; target_type: 'user' | 'role';
	target_id: string; detail: string; result: 'ok' | 'forbidden';
};

type RoleRow = Omit<AdminRole, 'permissions'> & { perm_code: string | null };
type SnapshotRow = Omit<RoleRow, 'status' | 'version'> & {
	role_status: AdminRole['status']; role_version: number; employee_id: string;
	username: string; display_name: string | null; role_id: string; employee_status: AdminEmployee['status'];
	employee_version: number; password_hash: string;
};

const roleColumns = `r.id, r.role_key, r.name, r.is_builtin, r.can_manage_rbac,
	(SELECT COUNT(*) FROM admin_users m WHERE m.role_id = r.id) AS member_count, p.perm_code`;
const defaultRole = "SELECT id FROM admin_roles WHERE id = 'default'";
const missingEmployeeRole = 'NOT EXISTS (SELECT 1 FROM admin_roles r WHERE r.id = admin_users.role_id)';

function seedDefaultRole(driver: GatewayDatabaseClient['driver']): Statement[] {
	const onConflict = driver === 'mysql' ? 'ON DUPLICATE KEY UPDATE id = id' : 'ON CONFLICT(id) DO NOTHING';
	return [
		statement(`INSERT INTO admin_roles (id, role_key, name, is_builtin)
			VALUES ('default', 'default', 'Default', TRUE) ${onConflict}`),
		statement("DELETE FROM admin_role_permissions WHERE role_id = 'default'"),
		statement("INSERT INTO admin_role_permissions (role_id, perm_code, granted_by) VALUES ('default', 'dashboard.read', 'system')"),
	];
}

function roleOf(row: RoleRow): AdminRole {
	return {
		id: row.id, role_key: row.role_key, name: row.name, status: row.status, version: Number(row.version),
		is_builtin: Boolean(row.is_builtin), can_manage_rbac: Boolean(row.can_manage_rbac),
		member_count: Number(row.member_count), permissions: [],
	};
}

function auditStatement(entry: AdminRbacAudit): Statement {
	return statement(
		'INSERT INTO admin_rbac_audit (id, actor_id, action, target_type, target_id, detail, result) VALUES (?, ?, ?, ?, ?, ?, ?)',
		entry.id, entry.actor_id, entry.action, entry.target_type, entry.target_id, entry.detail, entry.result,
	);
}

function reader(read: Read) {
	async function snapshot(field: 'id' | 'username', value: string): Promise<AdminEmployeeSnapshot | null> {
		const rows = await read<SnapshotRow>(statement(
			`SELECT ${roleColumns}, r.status AS role_status, r.version AS role_version,
				u.id AS employee_id, u.username, u.display_name, u.role_id,
				u.status AS employee_status, u.version AS employee_version, u.password_hash
			FROM admin_users u LEFT JOIN admin_roles r ON r.id = u.role_id
			LEFT JOIN admin_role_permissions p ON p.role_id = r.id WHERE u.${field} = ? ORDER BY p.perm_code`, value,
		));
		const row = rows[0];
		if (!row) return null;
		const role = row.id ? roleOf({ ...row, status: row.role_status, version: row.role_version }) : null;
		if (role) role.permissions = rows.flatMap((item) => item.perm_code === null ? [] : [item.perm_code]);
		return {
			employee: {
				id: row.employee_id, username: row.username, display_name: row.display_name,
				role_id: row.role_id, status: row.employee_status, version: Number(row.employee_version),
			},
			role,
			passwordHash: row.password_hash,
		};
	}
	return {
		employeeById: (id: string) => snapshot('id', id),
		employeeByUsername: (username: string) => snapshot('username', username),
		async defaultRoleExists() { return (await read(statement(defaultRole))).length > 0; },
		async hasMissingEmployeeRoles() {
			return (await read(statement(`SELECT 1 FROM admin_users WHERE ${missingEmployeeRole} LIMIT 1`))).length > 0;
		},
		async employeeIdentity(id: string): Promise<Pick<AdminEmployee, 'id' | 'status' | 'username'> | null> {
			return (await read<Pick<AdminEmployee, 'id' | 'status' | 'username'>>(statement(
				'SELECT id, status, username FROM admin_users WHERE id = ?', id,
			)))[0] ?? null;
		},
		async employeeIdentityByUsername(username: string): Promise<boolean> {
			const rows = await read<{ id: string }>(statement('SELECT id FROM admin_users WHERE username = ?', username));
			return rows.length > 0;
		},
		async employees() {
			return read<AdminEmployee>(statement(
				'SELECT id, username, display_name, role_id, status, version FROM admin_users ORDER BY username, id',
			));
		},
		async roles() {
			const rows = await read<RoleRow>(statement(
				`SELECT ${roleColumns}, r.status, r.version FROM admin_roles r
				LEFT JOIN admin_role_permissions p ON p.role_id = r.id ORDER BY r.name, r.id, p.perm_code`,
			));
			const roles = new Map<string, AdminRole>();
			for (const row of rows) {
				const role = roles.get(row.id) ?? roleOf(row);
				if (row.perm_code !== null) role.permissions.push(row.perm_code);
				roles.set(row.id, role);
			}
			return [...roles.values()];
		},
		async apiKeyScope(id: string): Promise<{ permissions_json: string; secret_key: string; status: 'active' | 'revoked' } | null> {
			return (await read<{ permissions_json: string; secret_key: string; status: 'active' | 'revoked' }>(statement(
				'SELECT permissions_json, secret_key, status FROM admin_api_keys WHERE id = ?', id,
			)))[0] ?? null;
		},
		async configValue(key: string): Promise<string | null> {
			const [row] = await read<{ value: string | null }>(statement('SELECT value FROM system_config WHERE `key` = ?', key));
			return row?.value ?? null;
		},
		async audits(filters: Partial<Pick<AdminRbacAudit, 'actor_id' | 'target_id' | 'result'>> & {
			start?: string; end?: string; limit: number; offset: number;
		}) {
			const clauses: Statement[] = [];
			if (filters.actor_id) clauses.push(statement('actor_id = ?', filters.actor_id));
			if (filters.target_id) clauses.push(statement('target_id = ?', filters.target_id));
			if (filters.result) clauses.push(statement('result = ?', filters.result));
			if (filters.start) clauses.push(statement('created_at >= ?', filters.start));
			if (filters.end) clauses.push(statement('created_at <= ?', filters.end));
			const where = clauses.length ? ' WHERE ' + clauses.map((clause) => clause.text).join(' AND ') : '';
			const values = clauses.flatMap((clause) => clause.values);
			const items = await read<AdminRbacAudit & { created_at: string }>(statement(
				`SELECT id, actor_id, action, target_type, target_id, detail, result, created_at
				FROM admin_rbac_audit${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
				...values, filters.limit, filters.offset,
			));
			const [count] = await read<{ total: number }>(statement(`SELECT COUNT(*) AS total FROM admin_rbac_audit${where}`, ...values));
			return { items, total: Number(count?.total ?? 0) };
		},
	};
}

type EmployeePatch = Partial<Pick<AdminEmployee, 'username' | 'display_name' | 'role_id' | 'status'>> & {
	password_hash?: string;
};
type RolePatch = Partial<Pick<AdminRole, 'name' | 'status' | 'can_manage_rbac'>>;
export type AdminIntegrationKeyPatch = Partial<{
	name: string; description: string | null; secret_key: string; key_prefix: string;
	permissions_json: string; status: 'active' | 'revoked';
}>;

function writes(statements: Statement[], driver: GatewayDatabaseClient['driver']) {
	function update(table: string, id: string, patch: Record<string, Value>, versioned: boolean) {
		const entries = Object.entries(patch);
		const set = entries.map(([column]) => column + ' = ?');
		set.push('updated_at = CURRENT_TIMESTAMP');
		if (versioned) set.push('version = version + 1');
		statements.push(statement(`UPDATE ${table} SET ${set.join(', ')} WHERE id = ?`, ...entries.map(([, value]) => value), id));
	}
	return {
		seedDefaultRole() { statements.push(...seedDefaultRole(driver)); },
		reassignMissingEmployeeRoles() {
			statements.push(statement(`UPDATE admin_users SET role_id = 'default', version = version + 1,
				updated_at = CURRENT_TIMESTAMP WHERE ${missingEmployeeRole}`));
		},
		createEmployee(id: string, username: string, displayName: string | null, hash: string) {
			statements.push(statement(
				"INSERT INTO admin_users (id, username, display_name, password_hash, role_id) VALUES (?, ?, ?, ?, 'default')",
				id, username, displayName, hash,
			));
		},
		updateEmployee(id: string, patch: EmployeePatch) { update('admin_users', id, patch, true); },
		revokeEmployeeSessions(id: string) {
			statements.push(statement('DELETE FROM admin_sessions WHERE admin_user_id = ?', id));
		},
		createRole(id: string, key: string, name: string, builtin = false, canManage = false) {
			statements.push(statement(
				'INSERT INTO admin_roles (id, role_key, name, is_builtin, can_manage_rbac) VALUES (?, ?, ?, ?, ?)',
				id, key, name, builtin, canManage,
			));
		},
		updateRole(id: string, patch: RolePatch) { update('admin_roles', id, patch, true); },
		deleteRole(id: string) { statements.push(statement('DELETE FROM admin_roles WHERE id = ?', id)); },
		replacePermissions(id: string, permissions: readonly string[], actor: string) {
			statements.push(statement('DELETE FROM admin_role_permissions WHERE role_id = ?', id));
			for (const permission of permissions) {
				statements.push(statement(
					'INSERT INTO admin_role_permissions (role_id, perm_code, granted_by) VALUES (?, ?, ?)', id, permission, actor,
				));
			}
		},
		insertSession(row: { tokenHash: string; username: string; employeeId: string; createdAt: string; expiresAt: string }) {
			statements.push(statement(
				'INSERT INTO admin_sessions (token_hash, username, admin_user_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
				row.tokenHash, row.username, row.employeeId, row.createdAt, row.expiresAt,
			));
		},
		upsertConfig(key: string, value: string) {
			const update = driver === 'mysql'
				? 'ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = CURRENT_TIMESTAMP(6)'
				: 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP';
			statements.push(statement('INSERT INTO system_config (`key`, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP) ' + update, key, value));
		},
		createKey(id: string, name: string, description: string | null, secret: string, permissions: string) {
			statements.push(statement(
				'INSERT INTO admin_api_keys (id, name, description, secret_key, key_prefix, permissions_json) VALUES (?, ?, ?, ?, ?, ?)',
				id, name, description, secret, secret.slice(0, 12), permissions,
			));
		},
		updateKey(id: string, patch: AdminIntegrationKeyPatch) {
			update('admin_api_keys', id, patch, false);
			if (patch.status) {
				const date = patch.status === 'revoked' ? 'CURRENT_TIMESTAMP' : 'NULL';
				statements.push(statement(`UPDATE admin_api_keys SET revoked_at = ${date} WHERE id = ?`, id));
			}
		},
		audit(entry: AdminRbacAudit) { statements.push(auditStatement(entry)); },
	};
}

function pgText(text: string): string {
	let ordinal = 0;
	return text.replace(/`key`/g, '"key"').replace(/\?/g, () => '$' + ++ordinal);
}

export function createAdminRbacRepository(db: GatewayDatabaseClient) {
	const read: Read = async <T extends object>({ text, values }: Statement): Promise<T[]> => {
		if (db.driver === 'd1') {
			const bindings = text.includes('FROM admin_rbac_audit')
				? values.map((value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? value.replace('T', ' ').slice(0, 19) : value)
				: values;
			return (await db.raw.prepare(text).bind(...bindings).all<T>()).results;
		}
		if (db.driver === 'postgres') return [...await db.raw.unsafe<T[]>(pgText(text), values)];
		const bindings = text.includes('FROM admin_rbac_audit')
			? values.map((value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value) ? toMySqlDateTime(value) : value)
			: values;
		const [rows] = await db.raw.query<RowDataPacket[]>(text, bindings);
		return rows as unknown as T[];
	};
	const repository = {
		...reader(read),
		async recordDenial(entry: AdminRbacAudit) { await read(auditStatement(entry)); },
		async mutate<T>(build: (tx: ReturnType<typeof reader> & ReturnType<typeof writes>) => Promise<T>, restoreDefault = false): Promise<T> {
			const statements: Statement[] = [];
			const write = writes(statements, db.driver);
			async function lockDefaultRole(query: Read) {
				const lock = statement(defaultRole + ' FOR UPDATE');
				if ((await query(lock)).length) return;
				if (restoreDefault) {
					for (const sql of seedDefaultRole(db.driver)) await query(sql);
					if ((await query(lock)).length) return;
				}
				throw new Error('RBAC lock role is missing');
			}
			if (db.driver === 'd1') {
				const [row] = await read<{ revision: number }>(statement('SELECT revision FROM admin_rbac_revision WHERE id = 1'));
				const result = await build({ ...reader(read), ...write });
				if (statements.length) {
					// A stale snapshot produces a CHECK error before any domain write.
					const guard = db.raw.prepare(`INSERT INTO admin_rbac_revision (id, revision)
						VALUES (1, COALESCE((SELECT revision + 1 FROM admin_rbac_revision WHERE id = 1 AND revision = ?), -1))
						ON CONFLICT(id) DO UPDATE SET revision = excluded.revision`).bind(row?.revision ?? -1);
					if (!row) throw new Error('RBAC revision row is missing');
					const batch = statements.map(({ text, values }) => db.raw.prepare(text).bind(
						...values.map((value) => typeof value === 'boolean' ? Number(value) : value),
					));
					await db.raw.batch([guard, ...batch]);
				} else {
					const [current] = await read<{ revision: number }>(statement('SELECT revision FROM admin_rbac_revision WHERE id = 1'));
					if (!row || current?.revision !== row.revision) throw new Error(RBAC_WRITE_CONFLICT);
				}
				return result;
			}
			if (db.driver === 'postgres') {
				return db.raw.begin(async (tx) => {
					const query: Read = async <R extends object>(sql: Statement): Promise<R[]> =>
						[...await tx.unsafe<R[]>(pgText(sql.text), sql.values)];
					await lockDefaultRole(query);
					const result = await build({ ...reader(query), ...write });
					for (const sql of statements) await query(sql);
					return result;
				}) as Promise<T>;
			}
			const connection = await db.raw.getConnection();
			try {
				await connection.beginTransaction();
				const query: Read = async <R extends object>(sql: Statement): Promise<R[]> => {
					const values = sql.values.map((value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(value)
						&& (sql.text.startsWith('INSERT INTO admin_sessions') || sql.text.includes('FROM admin_rbac_audit'))
						? toMySqlDateTime(value) : value);
					const [rows] = await connection.query<RowDataPacket[]>(sql.text, values);
					return rows as unknown as R[];
				};
				await lockDefaultRole(query);
				const result = await build({ ...reader(query), ...write });
				for (const sql of statements) await query(sql);
				await connection.commit();
				return result;
			} catch (error) {
				await connection.rollback();
				throw error;
			} finally {
				connection.release();
			}
		},
	};
	return {
		...repository,
		async repairMissingEmployeeRoles(): Promise<void> {
			if (await repository.defaultRoleExists() && !await repository.hasMissingEmployeeRoles()) return;
			for (let attempt = 0; ; attempt++) {
				try {
					await repository.mutate(async (tx) => {
						if (db.driver === 'd1' && !await tx.defaultRoleExists()) tx.seedDefaultRole();
						if (await tx.hasMissingEmployeeRoles()) tx.reassignMissingEmployeeRoles();
					}, true);
					return;
				} catch (error) {
					const code = (error as { code?: string } | null)?.code;
					const retryable = String(error).includes(RBAC_WRITE_CONFLICT) || code === 'ER_LOCK_DEADLOCK' || code === '40001';
					if (!retryable || attempt === 2) throw error;
				}
			}
		},
	};
}

export type AdminRbacRepository = ReturnType<typeof createAdminRbacRepository>;
