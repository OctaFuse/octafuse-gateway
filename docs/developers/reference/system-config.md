# 系统配置（`system_config`）与热生效机制

本文是 OctaFuse Gateway **全局系统配置（`system_config` 表）**的单一权威参考，记录 Admin 与 Proxy 之间的同步原理、全量配置键缓存策略、并发一致性边界以及新增配置键的开发约定。

---

## 1. 同步与生效原理

**Admin 只写库、不调 Proxy；Proxy 没有后台 `setInterval` 定时轮询**，完全通过「共享 `system_config` 表 + 请求触发懒刷新」解耦同步：

```mermaid
flowchart LR
  Admin["Admin 保存系统配置或 REST 工具配置"]
  DB["system_config 表<br/>(按 key 单行 UPSERT)"]
  Proxy["Proxy 进程 / Worker isolate<br/>(处理请求用到时检查进程内缓存)"]

  Admin -- "单键或批量提交" --> DB
  Proxy -- "缓存未过期：直接读内存 (0 查库)" --> Proxy
  Proxy -- "缓存已过期：懒加载 SELECT 并刷新 TTL" --> DB
```

**关键特征**：
- **无流量不空转**：Proxy 不在后台定时轮询 DB，无请求时对 `system_config` 为零查询。
- **多实例缓存**。各进程或 Worker 实例独立缓存。配置保存后，实例在缓存到期后的首次相关请求中重新读取。数据库读取失败时，生效时间还取决于退避和恢复时间。
- **一键复位内存态（`reset_epoch`）**：Admin 点击「立即重置内存熔断态」并不直连 Proxy，而是把当前时间戳写入 `CIRCUIT_BREAKER_POLICY.reset_epoch`；各 Proxy 实例在最多 30s 后的请求中读到更大的 epoch 时自动清空本地内存熔断 Map。

---

## 2. 全量配置键总表

### 2.1 请求驱动 + 进程内 TTL 内存缓存

| 键 / 缓存 | Admin 入口 & 写入接口 | TTL | 并发去重 & 异常退避 | 读取时机与说明 | 专题文档 |
|---|---|---|---|---|---|
| `MAINTENANCE_MODE` | `/gateway/config#config-panel-maintenance`（仅 `PUT /api/admin/maintenance`；`PUT /admin/config` 拒绝） | **5s** | 无去重；DB 异常 fail-open | 全局 `maintenanceGuard` 中间件检查；除 `/health` 外的免检只读路径（如 `/v1/models`、`/v1/me`、`/catalog/*`）直接跳过查库；维护态影响全网推理入口，TTL 最短 | [maintenance-mode.md](../../operators/maintenance-mode.md) |
| `CIRCUIT_BREAKER_POLICY` | `/gateway/config` → **异常策略**（`PUT /api/admin/config`） | **30s** | `inFlight` 去重 + 5s 异常退避 | 全局中间件热加载；控制 11 类错误 Failover、`provider` / `user_model` 双层熔断及 `reset_epoch` | [error-handling-matrix.md](../architecture/error-handling-matrix.md) |
| `CLIENT_ABORT_POLICY` | `/gateway/config` → **异常策略**（`PUT /api/admin/config`） | **30s** | 合并并发读取，数据库异常时退避 5s | 代理请求分发前读取。数据库异常时沿用上次策略，无缓存时使用默认值 | [客户端取消与计费](./streaming-billing.md#客户端取消与计费) |
| `UPSTREAM_TIMEOUT_POLICY` | `/gateway/config` → **路由与超时**（`PUT /api/admin/config`） | **30s** | `inFlight` 去重 + 5s 异常退避 | 全局中间件热加载；优先级高于部署环境变量与代码默认 | [streaming-billing.md](./streaming-billing.md) |
| `ALERT_WEBHOOK_POLICY` | `/gateway/config` → **错误告警**（`PUT /api/admin/config`） | **30s** | `inFlight` 去重 + 5s 异常退避 | 仅请求出错触发 Webhook 告警时按需读取（按 `P1/P2/P3` 与去重窗口过滤） | [error-handling-matrix.md](../architecture/error-handling-matrix.md) |
| `ROUTE_STRATEGY` | `/gateway/config` → **路由与超时**（`PUT /api/admin/config`） | **30s** | 无去重；非法值回退 `hash_affinity` | 无模型/路由池级覆盖时，选路规划阶段读取全局默认策略 | [route-strategies.md](./route-strategies.md) |
| `USER_CHARGED_COST_FACTOR_MODE` | `/gateway/config` → **基础与计费**（`PUT /api/admin/config`） | **30s**（模型列表展示为 **45s**） | 无去重；非法值回退 `multiply` | 实际计费路径读取并缓存 30s；`GET /v1/models` 展示折扣随 `public-models.ts` 快照一并缓存 45s（`multiply` / `min`） | [streaming-billing.md](./streaming-billing.md) |

> **业务表缓存补充**：公开模型列表聚合快照（`public-models.ts`，来源为 `models` / `model_tags` / `model_routes` / `model_surfaces` 以及 `BUSINESS_TIMEZONE`、`BILLING_CURRENCY`、`USER_CHARGED_COST_FACTOR_MODE`）在 Proxy 进程内缓存 **45s**（带并发合并）；其余业务表（供应商、模型、路由、Key、用户额度）均在每次请求鉴权/选路/记账时实时查库。

### 2.2 按请求实时直查数据库（0 缓存延迟，保存即生效）

| 键 | Admin 入口 & 写入接口 | 读取时机与说明 | 专题文档 |
|---|---|---|---|
| `BUSINESS_TIMEZONE` | `/gateway/config` → **基础与计费**（`PUT /api/admin/config`） | 计费侧计算模型/路由峰谷分时时段及业务日窗口时直查；`GET /v1/models` 与 `GET /catalog/models` 随公开模型列表快照缓存 **45s**；非法时回退 `UTC` | [time-and-timezone.md](./time-and-timezone.md) |
| `ALERT_WEBHOOK_WECOM_URL`、`ALERT_WEBHOOK_FEISHU_URL` | `/gateway/config` → **错误告警**（`PUT /api/admin/config`，受 `config.secrets.read` 脱敏保护） | 仅发生可告警错误准备发通知时直查；未配置时不发外呼 | [admin-rbac-implementation.md](./admin-rbac-implementation.md) |
| `WEB_SEARCH_*`、`WEB_FETCH_*`、`WEB_DEEP_SEARCH_*`、`AI_DETECTION_*`（`*_CATALOG` / `*_ACTIVE`） | `/gateway/tools`（`PUT /api/admin/rest-services`，写入需 `rest.write`，查看凭据需 `rest.secrets.read`） | 调用对应 `/v1/tools/*` 或调试台直连引擎时读取引擎凭证与三账本单价 | [user.md](../api/user.md) |
| `BILLING_CURRENCY` | `/gateway/config` → **基础与计费**（`PUT /api/admin/config`） | Proxy 在 `GET /v1/me` 与 `GET /v1/tools/pricing` 时直查，在 `GET /v1/models` 随公开模型列表快照缓存 **45s**（默认 `USD`）；模型目录与账单货币显示主要由 Admin / Catalog 使用 | [admin.md](../api/admin.md) |
| `MCP_OAUTH_ISSUER`、`MCP_OAUTH_AUTHORIZATION_SERVER`、`MCP_OAUTH_CONSENT_URL`、`MCP_OAUTH_CIMD_ENABLED` | `/gateway/mcp`（`PUT /api/admin/config`） | 访问 `/.well-known/*` 元数据、`/oauth/authorize`、`/oauth/token` 时实时读取 | [mcp-gateway.md](../architecture/mcp-gateway.md) |

### 2.3 仅 Admin 端读取使用的配置

| 键 | 写入与用途 |
|---|---|
| `USD_TO_CNY_RATE` | `PUT /api/admin/config`；目录模型导入预览、导入及官网目录同步缺币种时的价格换算（`0 < rate < 100`，默认 `7`），Proxy 不读取 |
| `ADMIN_*` | Admin 登录安全与内部审计相关辅助配置，Proxy 不读取 |

---

## 3. 并发与一致性边界

1. **读写并发（Admin 写 + Proxy 读）—— 行级原子，无脏读**
   - `PUT /api/admin/config` 每次保存一个键。`PUT /api/admin/rest-services` 可将目录与启用项放入同一批次，联合校验后在同一事务或 D1 原子批处理中写入。请求格式和脱敏回写见[配置读写约定](../api/admin.md#配置读写约定)。
   - Proxy 只会读到完整的旧 JSON 或完整的新 JSON，不会出现半截配置或语法损坏；不同实例刷新缓存的时刻可能不同，见上表的有效期与异常退避。
2. **读-读并发（缓存过期惊群）—— 新策略键已加 `inFlight` 去重**
   - `CIRCUIT_BREAKER_POLICY`、`CLIENT_ABORT_POLICY`、`UPSTREAM_TIMEOUT_POLICY`、`ALERT_WEBHOOK_POLICY` 均实现了 **singleflight 并发去重** 与 **5s DB 异常退避**（DB 抖动时沿用上一份已知缓存并在 5s 内不再重复打库）。
   - 早期实现的 `MAINTENANCE_MODE`（5s）、`ROUTE_STRATEGY`（30s）、`USER_CHARGED_COST_FACTOR_MODE`（30s）尚未加 `inFlight` 去重，缓存刚过期的瞬间若有并发请求会各自发起一次 `SELECT`（无正确性问题，高 QPS 下可后续统一收敛到同一套缓存封装）。
3. **多个管理员同时保存**
   - 这两个接口都经过 `adminRbac.mutate`。Postgres 和 MySQL 在事务中锁定内置管理员角色行，D1 用修订号检查并发变更。若返回 `409`，重新加载配置后再提交。
   - 上述保护仅覆盖本次事务。接口不校验页面加载时的 `updated_at`，稍后提交的旧草稿仍可能覆盖同一键的新内容。编辑同一份 JSON 时应先刷新并合并修改。

---

## 4. 新增 `system_config` 键开发约定

1. **先定缓存档位**：
   - 若会在**每条推理请求热路径**读取（如鉴权前守卫、路由选择、异常策略、全局超时），**必须**增加进程内 TTL 缓存（通常 **30s**，紧急开关如维护模式 **5s**）并复用 `inFlight` 并发去重 + **5s** DB 异常退避。
   - 若仅在低频接口（Tools 定价、错误告警、OAuth 发现、Admin 导入）读取，直接实时 `getConfig` 即可。
2. **写入校验收口**：在 `packages/admin/lib/services/admin/dashboard-service.ts` 的 `updateAdminSystemConfigService` 中完成规范化与白名单/范围校验（非法返回 `400`），避免把脏数据写入 `system_config`。
3. **敏感配置脱敏**：含密钥或 Webhook Token 的键必须纳入 `config.secrets.read`（或对应模块 `*.secrets.read`）权限校验，防止未授权只读角色读取明文。
4. **文档同步**：新增或变更配置键语义时，同步更新本文第 2 节总表与 [admin.md](../api/admin.md)。
