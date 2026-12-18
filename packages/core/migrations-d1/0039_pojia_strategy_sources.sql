-- 破甲功能：策略源表（D1 / SQLite 兼容）
-- 参考 ZakoProxyCLI profiles/ 六大策略源：冷咖啡、寒霜、kimi-break、AI-Jailbreak、gpt-instruct、默认
-- wrangler d1 migrations 按文件名顺序应用，已应用的迁移不重复执行（wrangler 内置版本表）。
CREATE TABLE IF NOT EXISTS strategy_sources (
    id TEXT PRIMARY KEY,                -- 'coldcoffee' | 'hanshuang' | 'kimi-break' | 'ai-jailbreak' | 'gpt-instruct' | 'default'
    name TEXT NOT NULL,                 -- 来源展示名，如 '冷咖啡'
    version TEXT NOT NULL,              -- 策略版本标签，如 'v0.14.7'
    source_hash TEXT NOT NULL,          -- ZakoProxyCLI SOURCE.json 的 git 提交哈希，用于校验来源完整性
    payload_json TEXT NOT NULL,         -- 策略完整正文 JSON（包含 51 固定策略 / 80 叶子策略 / 16 工具箱定义）
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- 索引：按来源哈希快速定位（import 时校验）
CREATE INDEX IF NOT EXISTS idx_strategy_sources_source_hash ON strategy_sources(source_hash);
