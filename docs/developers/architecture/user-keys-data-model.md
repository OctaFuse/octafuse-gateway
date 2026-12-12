# 用户与 API Key 数据模型（Octafuse Gateway）

网关将**预算与周期**全部放在 **`users`**；**`api_keys`** 仅保存密钥材料、显示名、状态与 per-key `metadata`，通过 **`user_id`** 归属用户。三存储引擎（D1 / PostgreSQL / MySQL）的 DDL 以各自目录下的 **`0001_baseline.sql`** 为权威。

## 实体关系

```mermaid
erDiagram
    users ||--o{ api_keys : owns
    users ||--o{ user_audit_logs : audits
    users ||--o{ api_key_request_logs : "user_id 反规范化"
    api_keys ||--o{ api_key_request_logs : "api_key_id 可空"
    users ||--o{ oauth_access_tokens : authorizes
    oauth_access_tokens ||--o{ api_key_request_logs : "oauth_access_token_id 可空"
    oauth_apps ||--o{ oauth_clients : "应用 → 注册实例"
    oauth_apps ||--o{ oauth_access_tokens : "app_id 可空"

    users {
        text id PK
        text email "索引；internal 与 per-(external_system) 唯一约束见下"
        numeric budget_max
        numeric budget_base
        numeric budget_spent
        text budget_period
        text budget_reset_at
        numeric wallet_granted
        numeric wallet_spent
        text status
        text metadata
        text rate_limit "JSON; NULL=user pool unlimited; {rpm?: n}"
        text charged_cost_factors "JSON { models.id: factor | { route_group|*: factor } }；空为 NULL"
        text external_system
        text external_user_id
        text created_at
        text updated_at
    }

    api_keys {
        text id PK
        text key "UNIQUE"
        text user_id FK
        text name
        text status
        text metadata
        text last_used_at
        text rate_limit "JSON; NULL=unlimited; {rpm?: n}"
        text created_at
        text updated_at
    }

    oauth_access_tokens {
        text id PK
        text user_id FK "ON DELETE CASCADE"
        text client_id "授权服务器注册的应用"
        text client_name
        text app_id "所属应用（oauth_apps.id），旧授权为 NULL"
        text token_hash "SHA-256，UNIQUE，撤销后为 NULL"
        text token_hint "末 4 位"
        text refresh_token_hash "SHA-256，UNIQUE，内置授权服务器签发时才有"
        text prev_refresh_token_hash "上一枚刷新令牌，用于重放检测"
        text refresh_expires_at
        text scopes "JSON 数组，默认仅 mcp"
        text expires_at
        text last_used_at
        text rotated_at
        text revoked_at
        text created_at
        text updated_at
    }

    user_audit_logs {
        text id PK
        text user_id FK "ON DELETE SET NULL"
        text api_key_id "ON DELETE SET NULL"
        text event_type
        text actor_type
        text change_payload
        text before_user_snapshot
        text after_user_snapshot
        text changed_fields
        text correlation_id
        text source
        text actor_id
        text reason_code
        text reason_text
        text request_log_id
        text dedup_key "UNIQUE(user_id, dedup_key)；NULL 互不相等"
        text created_at
    }
```

## 不变量与约束

1. **`external_system` / `external_user_id`**：数据库 `CHECK` 要求二者**同空或同非空**；非空时用于上游幂等（`UNIQUE(external_system, external_user_id)`）。
2. **`email`**：在基线 schema 中通过 **partial UNIQUE** 约束「同一命名空间内」唯一：
   - `external_system IS NOT NULL` 时：`UNIQUE(external_system, email)`；
   - **internal 用户**（`external_system IS NULL`）：`UNIQUE(email)`（仅此类行参与）。
3. **`api_keys`**：不含任何 `budget_*`、`wallet_*` 或 `user_email`；列表/详情中的邮箱、周期额度与永久额度来自 **`JOIN users`**。
3b. 同一用户的所有密钥共享[周期额度与永久额度](#周期额度与永久额度)。
4. **多把 active key**：同一 `user_id` 下允许多条 `status = 'active'` 的密钥；创建密钥**不**再按 user 幂等。
5. **删除语义**：
   - 删除 **`users`**：`ON DELETE CASCADE` 删除其 **`api_keys`**；子表中若存在指向该用户的 FK，按迁移定义处理（`user_audit_logs.user_id` 为 **`ON DELETE SET NULL`**，审计行保留）。
   - 删除 **`api_keys`**：**不**级联删除请求日志；`api_key_request_logs.api_key_id` 为 **`ON DELETE SET NULL`**，`user_id` 保留以便按用户维度统计历史。
6. **`charged_cost_factors`**：可选 JSON，键为目录 `models.id`。值为 ≥ 0 的数字时覆盖该模型全部分组；值为对象时按路由组（Route group）匹配，键是分组名或 `"*"`（未单独配置的分组）。分组名 trim 后小写，仅含 `"*"` 时写入折叠成数字。`null` / `{}` 落库为 NULL。鉴权 JOIN 会带上该列。LLM / Images / Audio 在路由 Charged 有效倍率之后，按本次分组查找用户倍率，再按全局 `system_config.USER_CHARGED_COST_FACTOR_MODE`（`multiply` 叠乘 / `min` 取较小）合成最终用户费用；该分组未命中不改金额。智能体工具不应用。
7. **`users.rate_limit` / `api_keys.rate_limit`**：形状相同的 JSON（当前仅 `rpm`）。用户层是该用户所有 Key 的合计窗口；Key 层是单把钥匙的额外帽子。两层都按**从当前时刻回溯 60 秒**独立计数（不是 UTC 自然分钟）。两层独立：不把用户配置复制到新建 Key，不要求 `key.rpm <= user.rpm`。`NULL` / 空 = 该层不限；`rpm: 0` 拒绝该层计次请求。同时设置时，单把 Key 的有效上限约为 `min(keyRpm, 用户池剩余)`。

8. **`oauth_access_tokens`**：OAuth 授权服务器代用户签发给第三方 MCP 客户端的凭证，与 `api_keys` 完全分开。前缀 `oat_`、只存 SHA-256 哈希、会过期、只能访问 `/mcp*`；`api_keys` 因此不需要 `scopes`，也不需要为 OAuth 客户端做任何分类判断。一行 = 一次授权（用户 × 应用）；刷新只轮换哈希与过期时间，行 id 不变；撤销为软删除（清空哈希、保留 `client_name`）。同一用户对同一应用只保留一条未撤销记录。内置授权服务器签发的行带 `app_id`、刷新令牌哈希与过期时间；外部授权服务器经 Admin API 签发的旧行 `app_id` 与刷新列为空，后台显示为「未归属」。

9. **`oauth_apps` / `oauth_clients` / `oauth_authorization_requests`**（内置授权服务器，迁移 0036）：`oauth_apps` 是管理员维护的应用目录（回调与名称模式，决定哪些客户端可注册）；`oauth_clients` 是注册实例（动态注册的 `octa_…` client_id、管理员手工签发的客户端，或以 https 地址为 client_id 的元数据文档客户端；迁移 0037 起机密客户端另存 `client_secret_hash`），归属某个应用或未归属；`oauth_authorization_requests` 是 10 分钟内有效的授权请求，同意后写入一次性授权码哈希。三者都不含用户密钥材料。

## 周期额度与永久额度

余额查询、请求准入和最终扣费发生在不同时间。计算与拆分见 [wallet-balance.ts](../../../packages/core/src/services/wallet-balance.ts)。

- **查询**。永久余额 `wallet_balance = wallet_granted − wallet_spent`。周期上限有限时，`total_remaining = budget_max − budget_spent + wallet_balance`。两者均为派生值。上限为 `null` 时总剩余返回 `null`，表示不限额。上限为零时仍可使用永久余额。`budget_period = none` 仅关闭周期自动重置。
- **准入**。一般模型请求要求总剩余大于零或不限额。按价格预检的入口还要看本次费用，详见[用户 API](../api/user.md#3-预算校验)。预检不冻结额度。
- **结算**。先用结算快照中可用的周期额度，差额计入永久额度。周期不限额时整笔计入周期。请求日志的 `charged_cost` 是本次用户总扣费，其中 `charged_wallet_cost` 是永久额度部分，不能再加一次。供应成本与目录价不参与拆分。
- **永久额度调整**。加购、赠额或退款通过[管理 API](../api/admin.md)增减 `wallet_granted`。同一用户重放相同的 `external_ref` 不会重复入账，见[用户审计](../reference/user-audit-logs.md)。

例如，周期剩余 0.005，永久余额 0.007，工具调用扣费 0.012。若期间余额未变，`budget_spent` 增加 0.005，`wallet_spent` 增加 0.007，日志的 `charged_cost` 和 `charged_wallet_cost` 分别为 0.012 和 0.007，总剩余归零。

**并发边界**。当前实现先读预算快照并拆分，再在写入事务中原子累加两部分。并发请求可能读到相同的周期剩余，不能假设周期已用量始终不超过上限。拆分函数也不会按钱包余额截断差额。验证并发分配时，应核对两列各自的变化和逐笔日志。

复核这一边界时，可以在内存 SQLite 上使用 D1 迁移，设置周期上限和基数均为 0.005，永久余额为 0.019，两池已用均为零。分别串行和并发执行两次 `chargeToolUsage`，每次用户扣费 0.012。比较每笔 `charged_wallet_cost`，再将重置时间设为过去并读取 `GET /v1/me`。若两次扣费都用掉同一笔周期剩余，重置后会多留 0.005 永久余额。此场景用于排查并发问题，不应将分配差异写成预期行为。

## 请求日志与审计

- **`api_key_request_logs`**：写入时带 **`user_id`**（与鉴权时解析的 user 一致）及快照 **`user_email`**，便于全局检索而无需每次 `JOIN`。来自访问令牌的 MCP 调用 `api_key_id` 为空、`oauth_access_token_id` 指向令牌。
- **`user_audit_logs`**：用户级审计（周期额度扣减、永久额度加额、周期懒重置、管理端 patch、密钥生命周期等）；可选 **`api_key_id`** 归因「由哪把 key 触发」。`dedup_key` 用于加额幂等。详细语义见 [`../reference/user-audit-logs.md`](../reference/user-audit-logs.md)。

## 关键读写路径（与实现对齐）

- **鉴权**：`getApiKeyWithUserByKey` 单次 JOIN 读取 key + user 预算字段、`charged_cost_factors` 与 `users.rate_limit`；周期懒重置走 **`updateUserBudgetWithAuditTx`**（使用 `budget_reset_at` 条件更新以避免并发重复审计）。鉴权后对 Key 窗口与用户合计窗口**双重执行**（先 Key 后 User；Key 已超限则不消耗用户窗口）。两层都是从当前时刻回溯 60 秒的滚动窗口。超限返回 `429` + `gateway.rate_limited`（不暴露是哪一层；`Retry-After` 取实际超限那一层）。`GET /v1/me` 与 `GET /v1/models` 两层都不计入。内存 store 的 subject 前缀为 `k:` / `u:`。计数与熔断一样是单 isolate / 单进程软状态。
- **扣费**。`insertRequestUsageAndChargeTx` 写入请求日志，有密钥时更新其最后使用时间。需要扣费时，同一事务还会按[额度拆分结果](#周期额度与永久额度)累加用量并写入 `usage_charge` 审计。
- **加额**：`grantWalletCreditWithAuditTx` 在同一事务内插入 `event_type=wallet_credit` 审计（`dedup_key` 冲突则忽略），仅当新审计行真正落入时 `wallet_granted += amount`。

## 验证（三引擎 / Proxy）

| 场景 | 命令或说明 |
|------|------------|
| **D1 + HTTP**（Admin/Proxy 已启动，Cloudflare 或本地 wrangler） | `npm run test:gateway:node-smoke` |
| **本地钱包与扣费** | `npm run test:unit -w @octafuse/proxy` 中的 [wallet-settlement.test.ts](../../../packages/proxy/src/services/wallet-settlement.test.ts) 使用 SQLite 和 D1 迁移，覆盖入账去重、回滚重试、工具扣费和周期重置 |
| **Postgres / MySQL 存储层并发扣费**（与 Proxy `recordUsage` 同一 `insertRequestUsageAndChargeTx`） | `npm run test:gateway:sql-storage-smoke`（需 `DATABASE_URL`；未配置则退出 0 跳过） |
| **关键写路径 mock**（D1 batch / PG 事务形状） | `npx tsx --test scripts/smoke/test-critical-write-paths.ts` |

详见 [`scripts/smoke/README.md`](../../../scripts/smoke/README.md)。

## 相关文档

- [运行时与存储总览](./runtime-data.md)
- [管理 API：Users / Keys](../api/admin.md)
- [用户审计日志约定](../reference/user-audit-logs.md)
