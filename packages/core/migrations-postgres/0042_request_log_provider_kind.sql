-- 快照请求时的供应商类型（providers.kind）；空串表示未分类，NULL 表示历史日志或非模型供应商请求。
SET search_path TO octafuse_gateway;

ALTER TABLE api_key_request_logs ADD COLUMN IF NOT EXISTS provider_kind TEXT;
