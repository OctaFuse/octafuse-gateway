# 破甲功能数据层：D1 Schema 与 KV 键规范

> 参考实现：[ZakoProxyCLI](https://github.com/mizaawa/ZakoProxyCLI)（Rust，v0.14.7）
> 目标：OctaFuse Gateway Cloudflare Workers + D1 部署（TypeScript monorepo）

---

## 1. 设计约束

| 约束 | 说明 |
|------|------|
| **Cloudflare Workers + D1** | 无文件系统、无常驻进程、无 PostgreSQL/MySQL。数据全量存在 D1（SQLite 兼容）与 KV。 |
| **运行时** | TypeScript，wrangler d1 migrations 按文件名顺序应用，已应用的不重复执行。 |
| **向后兼容** | 新增列/表不破坏既有读写；未启用破甲的密钥与路由保持完全透传。 |

---

## 2. D1 迁移（packages/core/migrations-d1/）

| 文件 | 内容 |
|------|------|
| `0039_pojia_strategy_sources.sql` | `strategy_sources` 表：策略源元数据 + 正文哈希 + 正文 JSON |
| `0040_pojia_strategy_bindings.sql` | `strategy_bindings` 表：客户端密钥 + 实际模型 ID → 策略源 + 模板 ID |
| `0041_pojia_model_mapping.sql` | `api_keys.strategy_models` 列（ALTER TABLE）；`model_strategy_mapping` 表 |

### 2.1 strategy_sources

```sql
CREATE TABLE IF NOT EXISTS strategy_sources (
    id TEXT PRIMARY KEY,                -- 'coldcoffee' | 'hanshuang' | 'kimi-break' | 'ai-jailbreak' | 'gpt-instruct' | 'default'
    name TEXT NOT NULL,                 -- 来源展示名，如 '冷咖啡'
    version TEXT NOT NULL,              -- 策略版本标签，如 'v0.14.7'
    source_hash TEXT NOT NULL,          -- ZakoProxyCLI SOURCE.json 的 git 提交哈希，用于校验来源完整性
    payload_json TEXT NOT NULL,         -- 策略完整正文 JSON（包含 51 固定策略 / 80 叶子策略 / 16 工具箱定义）
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_strategy_sources_source_hash ON strategy_sources(source_hash);
```

### 2.2 strategy_bindings

```sql
CREATE TABLE IF NOT EXISTS strategy_bindings (
    client_key_hash TEXT NOT NULL,              -- SHA256(clientKey)，避免明文存客户端密钥
    actual_model_id TEXT NOT NULL,              -- 上游真实模型 ID（映射后），精准匹配
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id),
    template_id TEXT,                           -- coldcoffee@模板ID@模型名Hex 解析出的模板 ID；固定策略时可为 NULL
    is_default INTEGER NOT NULL DEFAULT 0,      -- 0=专用策略，1=默认兜底策略
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (client_key_hash, actual_model_id)
);
```

优先级：密钥显式绑定 > 路由节点默认 > 全局默认兜底；单客户端+单模型最多一条专用策略。

### 2.3 model_strategy_mapping + api_keys.strategy_models

```sql
-- api_keys 增加 strategy_models 列（密钥级模型→策略绑定的 JSON 数组）
ALTER TABLE api_keys ADD COLUMN strategy_models TEXT DEFAULT NULL;

CREATE TABLE IF NOT EXISTS model_strategy_mapping (
    actual_model_id TEXT PRIMARY KEY,
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id),
    template_id TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_model_strategy_mapping_source ON model_strategy_mapping(strategy_source_id);
```

---

## 3. KV 键规范

D1 是权威存储，KV 作为热缓存降低读延迟（Workers 单次请求 CPU 受限，避免每次都查 D1）。

| KV 键 | 值 | 生效策略 |
|-------|-----|----------|
| `strategy:{sourceId}` | `strategy_sources.payload_json` | 策略源正文，导入/更新时同步刷新 |
| `binding:{keyHash}:{model}` | `{strategySourceId,templateId,isDefault}` JSON | 策略绑定，密钥/模型变更时同步刷新 |

**写路径**：先写 D1，再 `PUT` KV；KV 写失败不回滚 D1，但需在下次读取时做 D1/KV 一致性对账（D1 为准，自动回写 KV）。

**迁移一致性**：每条迁移文件可重复执行（`IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`），D1 免费层可直接运行 `wrangler d1 migrations apply`。

---

## 4. 与现有表的关系

| 表 | 关系 |
|-----|------|
| `api_keys` | 新增 `strategy_models TEXT` 列；现有 `id/key/user_id/name/status/metadata/last_used_at/created_at/updated_at` 列不变 |
| `strategy_sources` | 独立新表，策略源元数据与正文 |
| `strategy_bindings` | 引用 `strategy_sources(id)`；`client_key_hash` 为 SHA256，不直接存明文密钥 |
| `model_strategy_mapping` | 引用 `strategy_sources(id)`；加速精准模型匹配 |

---

## 5. 验证

```bash
cd octafuse-gateway
# 列出新增迁移
ls packages/core/migrations-d1/ | grep pojia
# 确认无 PostgreSQL/MySQL 专属语法
grep -REil "serial|jsonb|auto_increment|postgres|mysql" packages/core/migrations-d1/003[9-1]_pojia*.sql || echo NO_PG_MYSQL_SYNTAX
# 检查状态
git status --porcelain | head -20
```

---

## 6. 参考

- [破甲功能整体架构设计](pojia-architecture.md)（t1，已完成）
- [Cloudflare Workers 部署快速入门](../../operators/deployment/cloudflare-quickstart.md)
