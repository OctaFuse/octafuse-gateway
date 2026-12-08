-- 破甲功能：策略源增加注入控制列（D1 / SQLite 兼容）
-- 解决破甲降智：长正文占用模型注意力，正常任务表现下降。
--   inject_mode = 'always'（默认，每次请求注入）| 'on_demand'（仅敏感请求注入）
--   slim_enabled = 1 启用超长正文压缩（默认关，保持现状兼容）
--   slim_max_chars = 瘦身后正文上限字符数（默认 8000）
ALTER TABLE strategy_sources ADD COLUMN inject_mode TEXT NOT NULL DEFAULT 'always';
ALTER TABLE strategy_sources ADD COLUMN slim_enabled INTEGER NOT NULL DEFAULT 0;
ALTER TABLE strategy_sources ADD COLUMN slim_max_chars INTEGER NOT NULL DEFAULT 8000;
