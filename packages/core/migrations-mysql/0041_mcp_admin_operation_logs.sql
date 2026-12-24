CREATE TABLE mcp_admin_operation_logs (
    id VARCHAR(64) PRIMARY KEY,
    request_id VARCHAR(64) NOT NULL,
    started_at VARCHAR(40) NOT NULL,
    key_id VARCHAR(256),
    module_id VARCHAR(64),
    tool_name VARCHAR(128),
    operation_type VARCHAR(16) NOT NULL,
    outcome VARCHAR(32) NOT NULL,
    business_commit VARCHAR(32) NOT NULL,
    duration_ms INT NOT NULL,
    error_code VARCHAR(128),
    summary_json LONGTEXT NOT NULL,
    INDEX idx_mcp_admin_operation_logs_request (request_id),
    INDEX idx_mcp_admin_operation_logs_started (started_at)
) DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
