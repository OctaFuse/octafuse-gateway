-- 破甲功能：模型-策略映射表 + api_keys 策略列（MySQL）

-- 1) api_keys 增加 strategy_models 列（密钥级模型→策略绑定的 JSON 数组，向后兼容）
ALTER TABLE api_keys ADD COLUMN strategy_models TEXT DEFAULT NULL;

-- 2) 模型-策略映射表：实际模型 ID -> 策略源（用于精准匹配查询加速）
CREATE TABLE IF NOT EXISTS model_strategy_mapping (
    actual_model_id VARCHAR(255) PRIMARY KEY,    -- 上游真实模型 ID（映射后）
    strategy_source_id VARCHAR(64) NOT NULL,
    template_id VARCHAR(128) NULL,
    updated_at BIGINT NOT NULL DEFAULT UNIX_TIMESTAMP(),
    CONSTRAINT fk_model_strategy_mapping_source FOREIGN KEY (strategy_source_id) REFERENCES strategy_sources(id)
);

CREATE INDEX idx_model_strategy_mapping_source ON model_strategy_mapping(strategy_source_id);
