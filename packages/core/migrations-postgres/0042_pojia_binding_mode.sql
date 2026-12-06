-- 破甲功能：策略绑定增加注入模式（Postgres）
-- 对标 sub2api-armor-break 的 armor_break_mode：
--   replace = 整段替换上游 system 指令（默认，破甲强度最高）
--   prepend = 策略前置、保留原 system 指令
-- 历史行回填 'replace'（与 sub2api-armor-break 默认一致）。
SET search_path TO octafuse_gateway;

ALTER TABLE strategy_bindings ADD COLUMN IF NOT EXISTS mode TEXT NOT NULL DEFAULT 'replace';
