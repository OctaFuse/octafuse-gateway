-- 破甲功能：策略源增加注入控制列（Postgres）
-- 解决破甲降智：长正文占用模型注意力，正常任务表现下降。
--   inject_mode = 'always'（默认，每次请求注入）| 'on_demand'（仅敏感请求注入）
--   slim_enabled = true 启用超长正文压缩（默认 false，保持现状兼容）
--   slim_max_chars = 瘦身后正文上限字符数（默认 8000）
SET search_path TO octafuse_gateway;

ALTER TABLE strategy_sources ADD COLUMN IF NOT EXISTS inject_mode TEXT NOT NULL DEFAULT 'always';
ALTER TABLE strategy_sources ADD COLUMN IF NOT EXISTS slim_enabled BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE strategy_sources ADD COLUMN IF NOT EXISTS slim_max_chars INTEGER NOT NULL DEFAULT 8000;
