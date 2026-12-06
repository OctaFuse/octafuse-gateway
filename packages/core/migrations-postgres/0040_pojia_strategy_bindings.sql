-- 破甲功能：策略绑定表（Postgres）
-- 客户端密钥 + 实际模型 ID -> 策略源 + 模板 ID 的绑定
-- 策略按模型映射后的实际模型 ID 精确匹配，不按前缀推断。
SET search_path TO octafuse_gateway;

CREATE TABLE IF NOT EXISTS strategy_bindings (
    client_key_hash TEXT NOT NULL,              -- SHA256(clientKey)，避免明文存客户端密钥
    actual_model_id TEXT NOT NULL,              -- 上游真实模型 ID（映射后），精准匹配
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id),
    template_id TEXT,                           -- coldcoffee@模板ID@模型名Hex 解析出的模板 ID；固定策略时可为 NULL
    is_default SMALLINT NOT NULL DEFAULT 0,      -- 0=专用策略，1=默认兜底策略（单客户端+单模型最多 1 条）
    created_at BIGINT NOT NULL DEFAULT (extract(epoch from now()))::bigint,
    updated_at BIGINT NOT NULL DEFAULT (extract(epoch from now()))::bigint,
    PRIMARY KEY (client_key_hash, actual_model_id)
);

CREATE INDEX IF NOT EXISTS idx_strategy_bindings_source_id ON strategy_bindings(strategy_source_id);
CREATE INDEX IF NOT EXISTS idx_strategy_bindings_model_id ON strategy_bindings(actual_model_id);
