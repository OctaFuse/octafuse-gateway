SET search_path TO octafuse_gateway;

-- Per-owner integration keys: NULL owner belongs to the env-configured super admin;
-- non-NULL owner references admin_users(id). Existing keys stay NULL (super admin).
ALTER TABLE admin_api_keys ADD COLUMN owner_admin_user_id TEXT REFERENCES admin_users(id);
ALTER TABLE admin_api_keys DROP CONSTRAINT IF EXISTS admin_api_keys_name_key;

CREATE INDEX idx_admin_api_keys_owner ON admin_api_keys(owner_admin_user_id);
CREATE UNIQUE INDEX idx_admin_api_keys_owner_name_console
	ON admin_api_keys(name) WHERE owner_admin_user_id IS NULL;
CREATE UNIQUE INDEX idx_admin_api_keys_owner_name_employee
	ON admin_api_keys(owner_admin_user_id, name) WHERE owner_admin_user_id IS NOT NULL;
