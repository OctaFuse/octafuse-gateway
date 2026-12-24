-- Per-owner integration keys: NULL owner belongs to the env-configured super admin;
-- non-NULL owner references admin_users(id). Existing keys stay NULL (super admin).
-- SQLite cannot drop the inline UNIQUE on name, so rebuild admin_api_keys and enforce
-- per-owner name uniqueness via partial unique indexes.

CREATE TABLE admin_api_keys__owner (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	description TEXT,
	secret_key TEXT NOT NULL UNIQUE,
	key_prefix TEXT NOT NULL,
	permissions_json TEXT NOT NULL DEFAULT '[]',
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
	owner_admin_user_id TEXT REFERENCES admin_users(id),
	last_used_at TEXT,
	created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
	revoked_at TEXT
);

INSERT INTO admin_api_keys__owner (
	id, name, description, secret_key, key_prefix, permissions_json,
	status, owner_admin_user_id, last_used_at, created_at, updated_at, revoked_at
)
SELECT
	id, name, description, secret_key, key_prefix, permissions_json,
	status, NULL, last_used_at, created_at, updated_at, revoked_at
FROM admin_api_keys;

DROP TABLE admin_api_keys;
ALTER TABLE admin_api_keys__owner RENAME TO admin_api_keys;

CREATE INDEX idx_admin_api_keys_status ON admin_api_keys(status);
CREATE INDEX idx_admin_api_keys_owner ON admin_api_keys(owner_admin_user_id);
CREATE UNIQUE INDEX idx_admin_api_keys_owner_name_console
	ON admin_api_keys(name) WHERE owner_admin_user_id IS NULL;
CREATE UNIQUE INDEX idx_admin_api_keys_owner_name_employee
	ON admin_api_keys(owner_admin_user_id, name) WHERE owner_admin_user_id IS NOT NULL;
