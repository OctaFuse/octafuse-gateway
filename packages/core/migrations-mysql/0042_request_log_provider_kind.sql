-- 快照请求时的供应商类型（providers.kind）；空串表示未分类，NULL 表示历史日志或非模型供应商请求。
ALTER TABLE api_key_request_logs ADD COLUMN provider_kind VARCHAR(128) NULL;
