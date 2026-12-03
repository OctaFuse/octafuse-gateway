SET search_path TO octafuse_gateway;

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

ALTER TABLE admin_roles DROP COLUMN status, DROP COLUMN role_key;
