-- 破甲功能：模型-策略映射表 + api_keys 策略列（Postgres）
SET search_path TO octafuse_gateway;

-- 1) api_keys 增加 strategy_models 列（密钥级模型→策略绑定的 JSON 数组，向后兼容）
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS strategy_models TEXT DEFAULT NULL;

-- 2) 模型-策略映射表：实际模型 ID -> 策略源（用于精准匹配查询加速）
CREATE TABLE IF NOT EXISTS model_strategy_mapping (
    actual_model_id TEXT PRIMARY KEY,
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id),
    template_id TEXT,
    updated_at BIGINT NOT NULL DEFAULT (extract(epoch from now()))::bigint
);

CREATE INDEX IF NOT EXISTS idx_model_strategy_mapping_source ON model_strategy_mapping(strategy_source_id);
