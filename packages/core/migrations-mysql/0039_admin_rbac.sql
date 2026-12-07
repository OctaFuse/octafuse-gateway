CREATE TABLE admin_roles (
    id VARCHAR(128) PRIMARY KEY,
    role_key VARCHAR(128) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    is_builtin BOOLEAN NOT NULL DEFAULT FALSE,
    can_manage_rbac BOOLEAN NOT NULL DEFAULT FALSE,
    status VARCHAR(255) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    CHECK (NOT can_manage_rbac OR is_builtin)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE admin_users (
    id VARCHAR(128) PRIMARY KEY,
    username VARCHAR(255) NOT NULL UNIQUE,
    display_name VARCHAR(255),
    password_hash TEXT NOT NULL,
    role_id VARCHAR(128) NOT NULL,
    status VARCHAR(255) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    FOREIGN KEY (role_id) REFERENCES admin_roles(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE INDEX idx_admin_users_role_id ON admin_users(role_id);

CREATE TABLE admin_role_permissions (
    role_id VARCHAR(128) NOT NULL,
    perm_code VARCHAR(128) NOT NULL CHECK (perm_code <> '*'),
    granted_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    granted_by VARCHAR(255) NOT NULL,
    PRIMARY KEY (role_id, perm_code),
    FOREIGN KEY (role_id) REFERENCES admin_roles(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE admin_rbac_audit (
    id VARCHAR(128) PRIMARY KEY,
    actor_id VARCHAR(255) NOT NULL,
    action VARCHAR(128) NOT NULL,
    target_type VARCHAR(128) NOT NULL CHECK (target_type IN ('user', 'role')),
    target_id VARCHAR(128) NOT NULL,
    detail TEXT NOT NULL,
    result VARCHAR(128) NOT NULL CHECK (result IN ('ok', 'forbidden')),
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE INDEX idx_admin_rbac_audit_time ON admin_rbac_audit(created_at, id);
CREATE INDEX idx_admin_rbac_audit_target ON admin_rbac_audit(target_type, target_id, created_at);

ALTER TABLE admin_sessions ADD COLUMN admin_user_id VARCHAR(128) COLLATE utf8mb4_bin NULL,
    ADD CONSTRAINT fk_admin_sessions_employee FOREIGN KEY (admin_user_id) REFERENCES admin_users(id);
CREATE INDEX idx_admin_sessions_employee ON admin_sessions(admin_user_id);

-- Preserve existing sessions. Legacy console sessions keep a NULL admin_user_id;
-- authentication validates their username against the configured console account.

INSERT INTO admin_roles (id, role_key, name, is_builtin, can_manage_rbac) VALUES
    ('super_admin', 'super_admin', 'Super Admin', TRUE, TRUE),
    ('administrator', 'administrator', 'Administrator', TRUE, TRUE),
    ('default', 'default', 'Default', TRUE, FALSE);

INSERT INTO admin_role_permissions (role_id, perm_code, granted_by) VALUES
    ('default', 'dashboard.read', 'system'),
    ('administrator', 'dashboard.read', 'system'),
    ('administrator', 'users.read', 'system'),
    ('administrator', 'users.write', 'system'),
    ('administrator', 'user_keys.read', 'system'),
    ('administrator', 'user_keys.write', 'system'),
    ('administrator', 'user_keys.secrets.read', 'system'),
    ('administrator', 'providers.read', 'system'),
    ('administrator', 'providers.write', 'system'),
    ('administrator', 'providers.secrets.read', 'system'),
    ('administrator', 'models.read', 'system'),
    ('administrator', 'models.write', 'system'),
    ('administrator', 'routes.read', 'system'),
    ('administrator', 'routes.write', 'system'),
    ('administrator', 'config.read', 'system'),
    ('administrator', 'config.write', 'system'),
    ('administrator', 'config.secrets.read', 'system'),
    ('administrator', 'config.secrets.write', 'system'),
    ('administrator', 'catalog.read', 'system'),
    ('administrator', 'analytics.read', 'system'),
    ('administrator', 'logs.read', 'system'),
    ('administrator', 'audit.read', 'system'),
    ('administrator', 'playground.execute', 'system'),
    ('administrator', 'simulator.execute', 'system'),
    ('administrator', 'rest.read', 'system'),
    ('administrator', 'rest.write', 'system'),
    ('administrator', 'mcp.read', 'system'),
    ('administrator', 'mcp.write', 'system'),
    ('administrator', 'mcp.secrets.read', 'system'),
    ('administrator', 'maintenance.read', 'system'),
    ('administrator', 'maintenance.write', 'system'),
    ('administrator', 'oauth.read', 'system'),
    ('administrator', 'oauth.write', 'system'),
    ('administrator', 'oauth.consent', 'system'),
    ('administrator', 'rbac.roles.read', 'system'),
    ('administrator', 'rbac.roles.write', 'system'),
    ('administrator', 'rbac.staff.read', 'system'),
    ('administrator', 'rbac.staff.write', 'system'),
    ('administrator', 'rbac.assign', 'system'),
    ('administrator', 'rbac.audit.read', 'system');
