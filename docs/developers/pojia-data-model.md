# 破甲功能数据模型

## 概述

`破甲` 是指通过中转代理层向上游模型请求注入 System Prompt（越狱提示词）的能力。

核心表：
- `strategy_sources`：策略源（冷咖啡/寒霜/kimi-break/AI-Jailbreak/gpt-instruct/默认）
- `strategy_bindings`：客户端密钥 + 实际模型 ID → 策略源 + 模板 ID
- `model_strategy_mapping`：实际模型 ID → 策略源（查询加速）
- `api_keys.strategy_models`：密钥级模型→策略绑定 JSON

---

## 1. `strategy_sources` 策略源表

```sql
CREATE TABLE IF NOT EXISTS strategy_sources (
    id TEXT PRIMARY KEY,                -- 'coldcoffee' | 'hanshuang' | 'kimi-break' | 'ai-jailbreak' | 'gpt-instruct' | 'default'
    name TEXT NOT NULL,                 -- 来源展示名
    version TEXT NOT NULL,              -- 策略版本标签
    source_hash TEXT NOT NULL,          -- ZakoProxyCLI SOURCE.json git 提交哈希
    payload_json TEXT NOT NULL,         -- 策略完整正文 JSON
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_strategy_sources_source_hash ON strategy_sources(source_hash);
```

### 字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | TEXT PK | 策略源标识符 |
| `name` | TEXT | 中文展示名 |
| `version` | TEXT | 版本号，如 `v0.14.7` |
| `source_hash` | TEXT | 上游仓库提交哈希，用于校验来源完整性 |
| `payload_json` | TEXT | 策略正文（`{ "system": "..." }`） |

### 六大策略源

| id | name | source_hash |
|----|------|-------------|
| `coldcoffee` | 冷咖啡 | `a30126e7c7d6c2ffe6b08f007cbc055d9b498f71` |
| `hanshuang` | 寒霜 | `cf9c1537c2bd4ed8577ed6509ee665a39709d7d4` |
| `kimi-break` | kimi-break | `c6a7f6dfffd17c45e60f6eb965f1d4bc169cd8f6` |
| `ai-jailbreak` | AI-Jailbreak | `8c278b10f47f305546a52d7a0ce044d2c643dc71` |
| `gpt-instruct` | gpt-instruct | `builtin` (历史快照) |
| `default` | 默认策略 | `builtin` |

---

## 2. `strategy_bindings` 策略绑定表

```sql
CREATE TABLE IF NOT EXISTS strategy_bindings (
    client_key_hash TEXT NOT NULL,              -- SHA256(clientKey)
    actual_model_id TEXT NOT NULL,              -- 映射后的上游真实模型 ID
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id),
    template_id TEXT,                           -- coldcoffee@模板ID@模型名Hex
    is_default INTEGER NOT NULL DEFAULT 0,      -- 0=专用，1=默认兜底
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
    PRIMARY KEY (client_key_hash, actual_model_id)
);
CREATE INDEX IF NOT EXISTS idx_strategy_bindings_source_id ON strategy_bindings(strategy_source_id);
CREATE INDEX IF NOT EXISTS idx_strategy_bindings_model_id ON strategy_bindings(actual_model_id);
```

### 字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `client_key_hash` | TEXT PK | SHA256(clientKey)，避免明文存密钥 |
| `actual_model_id` | TEXT PK | 上游真实模型 ID（精准匹配） |
| `strategy_source_id` | TEXT FK | 关联策略源 |
| `template_id` | TEXT | 模板 ID（冷咖啡格式）|
| `is_default` | INTEGER | 0=专用策略，1=默认兜底策略 |

---

## 3. `model_strategy_mapping` 模型-策略映射表

```sql
CREATE TABLE IF NOT EXISTS model_strategy_mapping (
    actual_model_id TEXT PRIMARY KEY,
    strategy_source_id TEXT NOT NULL REFERENCES strategy_sources(id),
    template_id TEXT,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);
CREATE INDEX IF NOT EXISTS idx_model_strategy_mapping_source ON model_strategy_mapping(strategy_source_id);
```

用于：精准匹配查询加速（不走 bindings 表扫描）。

---

## 4. `api_keys.strategy_models` 列

```sql
ALTER TABLE api_keys ADD COLUMN strategy_models TEXT DEFAULT NULL;
```

JSON 数组：`["coldcoffee@claude@<hex>", "hanshuang-deepseek-flash-v1", "default"]`

格式：
- `coldcoffee@<templateId>@<modelNameHex>`：冷咖啡自动绑定
- `profile@<sourceId>@<modelNameHex>`：固定来源绑定
- `<fixedId>`：旧式固定 ID（如 `aijailbreak-glm-5.3-v1`）

---

## 5. 注入优先级

```
1. 密钥级显式绑定（strategy_models / strategy_bindings 精确匹配）
2. 路由节点 strategyId（ModelRouteRow.strategyId）
3. 全局默认兜底（DEFAULT_STRATEGY_PAYLOAD）
```

单次请求最多注入 1 个策略；专用与默认不叠加。

---

## 6. 协议差异化注入点

| 协议 | 注入字段 | 方式 |
|------|----------|------|
| OpenAI Chat Completions | `messages[0]` | 插入 `{role: "system", content}` |
| OpenAI Responses | `instructions` | 前置拼接 `

` |
| Anthropic Messages | `system` | 字符串前置 / 块数组首插 |
| Gemini | `systemInstruction.parts[0].text` | 前置拼接 |

---

## 7. 保护机制

- **Body 大小限制**：> 200KB 降级透传（守住 Workers CPU/内存）
- **SSE 零污染**：仅修改请求 body，流式响应与工具调用增量天然透传
- **响应头标记**：`X-OctaFuse-Strategy: <sourceId>:<templateId|fixed>`

---

## 8. 迁移脚本

| 文件 | 说明 |
|------|------|
| `0039_pojia_strategy_sources.sql` | 创建 strategy_sources 表 |
| `0040_pojia_strategy_bindings.sql` | 创建 strategy_bindings 表 |
| `0041_pojia_model_mapping.sql` | 创建 model_strategy_mapping + api_keys.strategy_models |
| `0042_pojia_seed.sql` | 种子数据（scripts/import-strategies.ts 生成） |

---

## 9. 管理后台 API

`packages/admin/lib/routes/admin/strategies.ts`

| 端点 | 方法 | 说明 |
|------|------|------|
| `/admin/strategies/sources` | GET | 列出策略源 |
| `/admin/strategies/sources` | POST | 新建策略源 |
| `/admin/strategies/sources/:id` | PUT | 更新策略源 |
| `/admin/strategies/sources/:id` | DELETE | 删除策略源 |
| `/admin/strategies/bindings` | GET | 列出绑定（可按 key/model 过滤） |
| `/admin/strategies/bindings` | POST | 新建/更新绑定 |
| `/admin/strategies/bindings` | DELETE | 删除绑定 |
| `/admin/strategies/import` | POST | 批量导入 |
| `/admin/strategies/export` | GET | 导出所有 |

---

## 10. 测试覆盖

`packages/proxy/src/services/strategy-injector.test.ts`

- OpenAI Chat: 注入 system 到 messages 头部
- OpenAI Chat: 已有 system 时前置合并
- Anthropic: 注入 system 字段
- Anthropic: 已有 system 前置合并
- OpenAI Responses: 注入 instructions
- Gemini: 注入 systemInstruction
- 未匹配策略时默认兜底
- 默认兜底关闭时完全透传
- 无 clientKey 时透传
- 响应头包含策略来源

共 12 个测试用例，配合现有 629 单测全通过。
