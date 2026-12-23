-- Per-owner integration keys: NULL owner belongs to the env-configured super admin;
-- non-NULL owner references admin_users(id). Existing keys stay NULL (super admin).
-- MySQL allows duplicate NULLs in composite UNIQUE indexes, so materialize owner_scope
-- as a generated column and enforce uniqueness on (owner_scope, name).
-- admin_users.id is utf8mb4_bin (0039) while admin_api_keys defaults to utf8mb4_unicode_ci,
-- and MySQL requires both sides of a foreign key to share one collation.

ALTER TABLE admin_api_keys
	ADD COLUMN owner_admin_user_id VARCHAR(128) COLLATE utf8mb4_bin NULL AFTER status,
	ADD COLUMN owner_scope VARCHAR(128) AS (COALESCE(owner_admin_user_id, '')) STORED AFTER owner_admin_user_id,
	DROP INDEX name,
	ADD CONSTRAINT fk_admin_api_keys_owner FOREIGN KEY (owner_admin_user_id) REFERENCES admin_users(id),
	ADD INDEX idx_admin_api_keys_owner (owner_admin_user_id),
	ADD UNIQUE INDEX idx_admin_api_keys_owner_name (owner_scope, name);
