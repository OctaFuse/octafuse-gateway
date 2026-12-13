# 用户审计日志（`user_audit_logs`）

网关将预算变更、用量扣费、用户/密钥生命周期及管理端操作写入 **`user_audit_logs`**（**用户维度**；可选 **`api_key_id`** 归因到具体密钥）。

对外管理 API 路径历史名为 **`/api/admin/budget-audit-logs`**（内部 Hono 挂载 **`/admin/budget-audit-logs`**），数据源已为 **`user_audit_logs`** 表；按用户筛选的子资源为 **`GET /api/admin/users/:id/audit-logs`**。

## 语义模型（Event / Actor / Cause）

| 维度 | 列 | 含义 |
|------|-----|------|
| **Event** | `event_type` | 业务事件：`usage_charge`、`period_reset`、`admin_adjust`、`wallet_credit`、`key_created`、`key_revoked`、`key_deleted`、`user_created`、`user_deleted` 等。 |
| **Actor** | `actor_type` + `actor_id` | `system` / `admin` / `service` 与稳定 principal（新写入为 `console:<username>` 或 `admin_key:<id>`；历史 `admin:gateway_master_key` 保持原样）。 |
| **Cause** | `source` + `reason_code` + `reason_text` | 入口通道、机器可筛码、人类可读说明。 |
| **快照** | `before_user_snapshot` / `after_user_snapshot` / `changed_fields` | `UserAuditSnapshot` JSON；金额类展示以快照为准。 |
| **扩展** | `change_payload` | JSON：周期前后值、管理端 patch 摘要、删除上下文、`wallet_credit` 的 `{ amount, kind, external_ref }` 等。 |
| **幂等** | `dedup_key` | 可空。`wallet_credit` 写入 `external_ref`；`UNIQUE(user_id, dedup_key)`（Postgres 为 `WHERE dedup_key IS NOT NULL`）。NULL 互不相等，既有审计行不受影响。 |

### `actor_id` 取值约定

`actor_type` 只到类别，不足以定位到具体操作者：`admin` 既包含后台控制台会话，也包含每一把集成密钥。追责与密钥泄露回溯依赖 `actor_id`，其格式为 **`<kind>:<identifier>`**：

| 前缀 | 含义 | 示例 |
|------|------|------|
| `console` | 浏览器控制台会话，identifier 为登录用户名 | `console:admin` |
| `admin_key` | 集成密钥（Integration Key），identifier 为 `admin_api_keys.id` | `admin_key:8f3c…` |
| `admin` | 历史 Master Key 调用，保持原样不回填 | `admin:gateway_master_key` |
| `system` | 网关自动化（扣费、周期重置） | `system:gateway` |
| `service` | 内部服务（用户幂等创建等） | `service:user_provision` |

因此「后台管理员操作」与「集成密钥经 Admin API 操作」的区分靠 `actor_id` 前缀，而非 `actor_type`。枚举定义见 `packages/core/src/db/user-audit-catalog.ts` 的 `USER_AUDIT_ACTOR_KINDS`。

写入前由 `assertAndFinalizeUserAuditInsert`（`packages/core/src/db/user-audit-catalog.ts`）做枚举与缺省归一化。跨服务审计载荷类型为 **`InsertUserBudgetAuditLogParams`**（`packages/core/src/db/user-budget-audit-params.ts`），映射到插入行见 **`userBudgetAuditToInsertRow*`**（`packages/core/src/db/user-budget-audit-mapper.ts`）。

## 典型写入场景

### 1. 用量扣费（`usage_charge`）

实际扣减额度时，`insertRequestUsageAndChargeTx` 在同一事务中写入请求日志、更新用户余额并写入 `usage_charge`。这些审计的 `source` 为 `gateway_usage`，可用 `reason_code` 区分入口。

| 记账入口 | `reason_code` |
| --- | --- |
| 文本和向量 `recordUsage` | `request_usage_charged_cost` |
| 图像 `recordImageUsage` | `image_usage_charged_cost` |
| 音频 `recordAudioUsage` | `audio_usage_charged_cost` |
| REST 与 MCP 工具 `chargeToolUsage` | `tool_usage_charged_cost` |

对账时用 `user_audit_logs.request_log_id` 关联 `api_key_request_logs.id`。上述入口也将该 ID 写入 `correlation_id`。按[额度拆分规则](../architecture/user-keys-data-model.md#周期额度与永久额度)核对周期与永久额度。没有扣费的请求可以只有请求日志。文本流取消后若仍取得计费用量，也可能有扣费审计，详见[取消与计费](./streaming-billing.md#客户端取消与计费)。

### 1b. 永久额度加额（`wallet_credit`）

- **代码**：`grantWalletCreditWithAuditTx`；Admin `POST /api/admin/users/:id/wallet/credit`。
- **Cause**：`source=admin_wallet`；`reason_code=wallet_credit_<kind>`（`topup` / `signup_bonus` / `admin_adjust` / `refund`）。
- **幂等**：`dedup_key = external_ref`。同一 `(user_id, external_ref)` 重放只入账一次，响应 `duplicate`。金额允许负值（退款扣回）。
- **查询**：现有 `GET /api/admin/budget-audit-logs?user_id=&event_type=wallet_credit`，不另建流水端点。

### 2. 鉴权 / 读详情时的周期懒重置（`period_reset`）

- `packages/proxy/src/services/api-key-auth.ts`、`packages/core/src/services/user-service.ts` 等路径在需要持久化 lazy reset 时调用 **`updateUserBudgetWithAuditTx`**。

### 3. 用户幂等创建（`user_created`）

- `getOrCreateUser` 首次落库后写入；`actor_type=service`，`source` 随入口（如 `gateway_user_provision`）。

### 4. 新建密钥（`key_created`）

- `createKey` → `createApiKeyWithAudit`；`source=key_provision`。

### 5. 吊销 / 删除密钥（`key_revoked` / `key_deleted`）

- 管理端 PATCH `revoked` 或 DELETE 密钥前写入；`source` 为 `admin_keys` / `admin_user_key` 等。

### 6. 管理端 PATCH 用户 / 密钥（`admin_adjust`）

- `packages/admin/lib/services/admin/users-service.ts`、`keys-service.ts`。
- **Cause**：`source=admin_users`；`reason_code` / `reason_text` 随 patch 场景（如门户订阅激活、过期回收）。仅改永久额度绝对值（`wallet_granted` / `wallet_spent`）时 `reason_code=admin_patch_wallet`；周期额度变化时仍为 `admin_patch_budget`。

### 7. 管理端预算转换（`admin_adjust` + `budget/transition`）

- **代码**：`packages/core/src/services/budget-transition-service.ts` → `applyBudgetTransition`；Admin 路由 `POST /api/admin/users/:id/budget/transition`。
- **事务**：`applyUserBudgetTransitionWithAuditTx`（更新 `users.budget_*` 与审计同事务）。
- **Cause**：`source=admin_budget_transition`，`reason_code=budget_transition`；`reason_text` 由调用方传入（如门户 `wechat_pay:active`、Stripe/Creem 换档）。
- **与 PATCH 区分**：PATCH 绝对值/重置走 `source=admin_users`；带结转语义的换档走本通道。

### 8. 用户物理删除（`user_deleted`）

- 删除前写入；随后删除 `users` 行，`user_audit_logs.user_id` 由外键 **`ON DELETE SET NULL`**，历史行保留（身份见快照 / `change_payload`）。

## 相关接口与表结构

- 全局列表：`GET /api/admin/budget-audit-logs`（查询参数含 `user_id`、`api_key_id`、`user_email`、`event_type`、`actor_type`、`actor_id`、`actor_kind`、`reason_code`、`source`、`correlation_id`、时间窗等）— 详见 [api/admin.md](../api/admin.md)。
  - `actor_id`：精确匹配完整主体，如 `actor_id=admin_key:8f3c…`，用于锁定单把密钥做的全部改动。
  - `actor_kind`：按上表前缀过滤，可重复或逗号分隔取并集，如 `actor_kind=console&actor_kind=admin_key`；非法值静默忽略。
- 基线 DDL：`packages/core/migrations-{d1,postgres,mysql}/0001_baseline.sql` 中 `CREATE TABLE user_audit_logs` 与相关索引；`0025_user_audit_actor_index.sql` 补 `(actor_id, created_at)` 索引以支撑上述两个过滤。`0027_user_wallet_credit.sql` 增加 `dedup_key` 与 `UNIQUE(user_id, dedup_key)`。

## 管理端访问审计

早期版本曾提供独立的 `admin_audit_logs` 表与「Access Audit」页面，记录 Admin API 的写操作与权限拒绝。该功能在**单管理员账号**下与本表信息重叠，且被限制为 Console Session 专属而无法对接外部系统，已整体移除（含建表语句）。认证类安全事件改由结构化日志承载，见 [api/admin.md](../api/admin.md) 的认证章节。待多管理员账号体系落地后再重新设计，届时应一并支持外部系统按权限读取。

## 旧文档名

历史文件名 **`budget-audit-logs.md`** 仍保留为跳转入口，避免外部链接失效；正文以本文为准。
