-- 快照请求时的供应商类型（providers.kind）；空串表示未分类，NULL 表示历史日志或非模型供应商请求。
ALTER TABLE api_key_request_logs ADD COLUMN provider_kind TEXT;

-- 新日志写入 ISO 时间；查询按表达式统一旧 UTC 文本与 ISO 时间，不改写存量行。
CREATE INDEX IF NOT EXISTS idx_request_logs_utc_created_at
ON api_key_request_logs (strftime('%Y-%m-%dT%H:%M:%fZ', created_at));
