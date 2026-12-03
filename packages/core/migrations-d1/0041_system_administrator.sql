-- Keep administrator IDs and membership intact, including disabled accounts.
UPDATE admin_roles SET can_manage_rbac = TRUE, version = version + 1
WHERE id = 'administrator' AND role_key = 'administrator' AND is_builtin = TRUE;

DELETE FROM admin_roles WHERE id IN ('super_admin', 'default') AND is_builtin = TRUE
    AND NOT EXISTS (SELECT 1 FROM admin_users WHERE admin_users.role_id = admin_roles.id);

-- Retain old role IDs and grants for accounts still referencing a retired role.
UPDATE admin_roles SET is_builtin = FALSE, can_manage_rbac = FALSE, version = version + 1
WHERE id IN ('super_admin', 'default') AND is_builtin = TRUE;

-- Preserve the old login restriction at the account level.
DELETE FROM admin_sessions WHERE admin_user_id IN (
    SELECT u.id FROM admin_users u JOIN admin_roles r ON r.id = u.role_id WHERE r.status = 'disabled'
);
UPDATE admin_users SET status = 'disabled', version = version + 1, updated_at = CURRENT_TIMESTAMP
WHERE status = 'active' AND role_id IN (SELECT id FROM admin_roles WHERE status = 'disabled');

-- SQLite cannot drop a column with an inline UNIQUE constraint.
-- D1 applies the file in one transaction. Defer member references until the
-- original parent IDs are restored, and preserve grants affected by ON DELETE CASCADE.
PRAGMA defer_foreign_keys = ON;

CREATE TABLE admin_roles_id_migration AS
SELECT id, name, is_builtin, can_manage_rbac, version, created_at, updated_at FROM admin_roles;
CREATE TABLE admin_grants_id_migration AS
SELECT role_id, perm_code, granted_at, granted_by FROM admin_role_permissions;

DROP TABLE admin_roles;
CREATE TABLE admin_roles (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    is_builtin INTEGER NOT NULL DEFAULT FALSE,
    can_manage_rbac INTEGER NOT NULL DEFAULT FALSE,
    version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK (NOT can_manage_rbac OR is_builtin)
);
INSERT INTO admin_roles (id, name, is_builtin, can_manage_rbac, version, created_at, updated_at)
SELECT id, name, is_builtin, can_manage_rbac, version, created_at, updated_at FROM admin_roles_id_migration;
INSERT INTO admin_role_permissions (role_id, perm_code, granted_at, granted_by)
SELECT role_id, perm_code, granted_at, granted_by FROM admin_grants_id_migration;

DROP TABLE admin_grants_id_migration;
DROP TABLE admin_roles_id_migration;

-- Add an index for mixed legacy UTC/ISO reads without rewriting any log row.
CREATE INDEX IF NOT EXISTS idx_request_logs_utc_created_at
ON api_key_request_logs (strftime('%Y-%m-%dT%H:%M:%fZ', created_at));
