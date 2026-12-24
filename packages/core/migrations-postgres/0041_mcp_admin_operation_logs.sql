SET search_path TO octafuse_gateway;

-- Independent best-effort MCP receipts. No business foreign keys or cascade.
CREATE TABLE mcp_admin_operation_logs (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    started_at TIMESTAMPTZ NOT NULL,
    key_id TEXT,
    module_id TEXT,
    tool_name TEXT,
    operation_type TEXT NOT NULL,
    outcome TEXT NOT NULL,
    business_commit TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    error_code TEXT,
    summary_json TEXT NOT NULL
);
CREATE INDEX idx_mcp_admin_operation_logs_request ON mcp_admin_operation_logs (request_id);
CREATE INDEX idx_mcp_admin_operation_logs_started ON mcp_admin_operation_logs (started_at);
