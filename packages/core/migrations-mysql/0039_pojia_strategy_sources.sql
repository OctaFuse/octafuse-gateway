-- 破甲功能：策略源表（MySQL）
-- 参考 ZakoProxyCLI profiles/ 六大策略源：冷咖啡、寒霜、kimi-break、AI-Jailbreak、gpt-instruct、默认
CREATE TABLE IF NOT EXISTS strategy_sources (
    id VARCHAR(64) PRIMARY KEY,          -- 'coldcoffee' | 'hanshuang' | 'kimi-break' | 'ai-jailbreak' | 'gpt-instruct' | 'default'
    name VARCHAR(255) NOT NULL,           -- 来源展示名，如 '冷咖啡'
    version VARCHAR(64) NOT NULL,         -- 策略版本标签，如 'v0.14.7'
    source_hash VARCHAR(128) NOT NULL,    -- ZakoProxyCLI SOURCE.json 的 git 提交哈希，用于校验来源完整性
    payload_json MEDIUMTEXT NOT NULL,     -- 策略完整正文 JSON
    created_at BIGINT NOT NULL DEFAULT UNIX_TIMESTAMP(),
    updated_at BIGINT NOT NULL DEFAULT UNIX_TIMESTAMP()
);

CREATE INDEX idx_strategy_sources_source_hash ON strategy_sources(source_hash);
