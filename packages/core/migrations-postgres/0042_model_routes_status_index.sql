-- 公开模型列表（GET /v1/models、GET /catalog/models）全量扫描 status = 'active' 的活跃路由。
-- 现有 idx_model_routes_model_status_group_priority 以 model_id 为前导列，无法通过前缀直接过滤 status。
-- 大表上建索引会持有写锁，可在低峰先手工执行同名的 CREATE INDEX CONCURRENTLY，本迁移的 IF NOT EXISTS 会直接跳过。
SET search_path TO octafuse_gateway;

CREATE INDEX IF NOT EXISTS idx_model_routes_status_model_priority
  ON model_routes(status, model_id, priority DESC);
