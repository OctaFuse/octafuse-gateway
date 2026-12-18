-- 模型「限流」标记：rate_limited = 1 表示该模型上游存在请求频率限制，由管理员手动开关。
-- 0 / NULL 均视为未标记（运行时用 COALESCE(rate_limited, 0)），存量行为不变。
SET search_path TO octafuse_gateway;

ALTER TABLE models ADD COLUMN IF NOT EXISTS rate_limited INTEGER NOT NULL DEFAULT 0;
