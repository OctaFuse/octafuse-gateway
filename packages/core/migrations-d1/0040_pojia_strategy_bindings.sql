-- 破甲功能：策略绑定表（D1 / SQLite 兼容）
-- 客户端密钥 + 实际模型 ID -> 策略源 + 模板 ID 的三元绑定
-- 策略按模型映射后的实际模型 ID 精确匹配，不按前缀推断。
CREATE TABLE IF NOT EXISTS strategy_bindings (
    client_key_hash TEXT NOT NULL,              -- SHA256(clientKey)，避免明文存客户端密钥
    actual_model_id TEXT NOT NULL,              -- 上游真实模型 ID（映射后），精准匹配
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id), -- 关联策略源
    template_id TEXT,                           -- coldcoffee@模板ID@模型名Hex 解析出的模板 ID；固定策略时可为 NULL
    is_default INTEGER NOT NULL DEFAULT 0,      -- 0=专用策略，1=默认兜底策略（单客户端+单模型最多 1 条）
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (client_key_hash, actual_model_id)
);

-- 索引：按策略源反向查询哪些密钥绑定了该策略（用于策略源下线前检查）
CREATE INDEX IF NOT EXISTS idx_strategy_bindings_source_id ON strategy_bindings(strategy_source_id);
-- 索引：按模型反向查询（用于模型级策略概览）
CREATE INDEX IF NOT EXISTS idx_strategy_bindings_model_id ON strategy_bindings(actual_model_id);
