# 管理接口

后台 Console Session 与具名 Admin API Key 共用的管理 API。

## 部署与路径（Octafuse）

- **对外 URL**：`{GATEWAY_MASTER_URL}/api/admin/...`。将 `GATEWAY_MASTER_URL` 设为管理后台（`packages/admin`）的根地址。例如，创建用户 API Key 使用 `POST /api/admin/keys`。管理后台可运行在 Cloudflare Workers 或 Node.js 上。
- **本文档中的路径**：一律指内部 Hono 挂载路径 **`/admin/...`**（与实现代码一致）；集成时请将前缀换成 **`/api/admin`**。

## 认证

外部系统在请求头中携带具名 Admin API Key：

```bash
Authorization: Bearer sk-admin-<64 hex characters>
```

浏览器登录会创建数据库 Session，并通过 `admin_session` Cookie 识别为控制台超管（`console:<username>`，拥有全部权限）或 RBAC 员工账号（`employee:<id>`，按所属角色授权）。集成密钥管理（`/admin/access-keys/*`）与 RBAC 管理（`/admin/rbac/*`）仅限浏览器会话访问，其中具备 `admin_keys.read` / `admin_keys.write` 的会话可在自身权限范围内查看或管理集成密钥。

集成密钥（Integration Keys）在后台 **系统 → 集成密钥（Integration Keys）** 创建。每个外部集成应使用独立、最小权限 Key；Key 主体记录为 `admin_key:<id>`。权限按功能分只读和读写两档：`dashboard.read`、`users.*`、`user_keys.*`、`providers.*`、`models.*`、`routes.*`、`config.*`、`rest.*`、`mcp.*`、`analytics.models.read`、`analytics.providers.read`、`analytics.users.read`、`analytics.reliability.read`、`logs.read`、`audit.read`。`*.write` 自动包含对应 `*.read`。调试台使用 `routes.write`，维护模式使用 `config.read` / `config.write`，OAuth 应用与同意页使用 `mcp.read` / `mcp.write`。业务 API Key 随 `user_keys.read` 返回明文。四个含敏感字段模块的明文查看权限各自独立且不随 write 自动授予：供应商 API Key 需 `providers.secrets.read`（并要求 `providers.read`）、REST 引擎密钥需 `rest.secrets.read`（`GET /admin/rest-services` 要求 `rest.read`，`GET /admin/config` 中 `*_CATALOG` 也受该权限保护）、MCP 上游地址与鉴权头需 `mcp.secrets.read`（并要求 `mcp.read`）、敏感系统配置需 `config.secrets.read`（`GET /admin/config` 要求 `config.read`，非 `*_CATALOG` 敏感键受该权限保护）；`*` 代表全部可委派业务权限，不包含集成密钥、RBAC 或 Session 管理。

升级迁移会把非空 `system_config.MASTER_KEY` 原值复制为普通全权限 Key `legacy-master`，确保旧调用方继续工作；随后的迁移会删除该配置行。新认证只读取 `admin_api_keys`。请在稳定后为外部系统创建具名 Key，并轮换或吊销 `legacy-master`。

无效或已吊销 Key 返回 `401`；权限不足返回 `403`（`code: "ADMIN_PERMISSION_DENIED"`）。任何 Bearer Key（包括 `*`）均不能访问 `/admin/access-keys/*` 与 `/admin/rbac/*`。

登录成功 / 失败、登出与 `401` 未认证不落库，而是以结构化 JSON 写入日志流（Cloudflare Logs / 容器 stdout），`event` 取值 `admin.auth.login`、`admin.auth.login_failed`、`admin.auth.logout`、`admin.auth.unauthorized`，附带 `client_ip`、`user_agent`，Bearer 场景另附 `key_prefix`（前 12 位）。请在日志平台按 `event` 建立告警规则（例如同一 IP 的 `admin.auth.login_failed` 频次）。

## 时间与时区约定

存储 / 查询 / 业务日界 / `BUSINESS_TIMEZONE` 的完整约定见 **[time-and-timezone.md](../reference/time-and-timezone.md)**。摘要：库内 UTC；API 时间字段返回 ISO 8601 UTC（`Z`）；Admin 墙钟与业务日界按 `BUSINESS_TIMEZONE`。

- **计费币种**：`system_config.BILLING_CURRENCY` 仅允许 **`USD`** 或 **`CNY`**（各库的 **`0002_seed.sql`** 默认 `USD`），与 `pricing_profile` / Key 预算数值单位一致；`GET /v1/me` 返回 `billing_currency`（见用户接口文档）。**`PUT /admin/config`** 写入该键时由服务端白名单校验。
- **全局路由策略**：`system_config.ROUTE_STRATEGY`（默认 `hash_affinity`；四选一，见 [route-strategies.md](../reference/route-strategies.md)）。**`PUT /admin/config`** 白名单校验；Route Pool / 模型级配置可覆盖。
- **用户计费倍率合成**：`system_config.USER_CHARGED_COST_FACTOR_MODE`（默认 `multiply`；另允许 `min`）。控制 `users.charged_cost_factors` 如何与路由 Charged 有效倍率合成最终用户费用。**`PUT /admin/config`** 白名单校验；Proxy 进程内缓存约 30s。
- **Proxy 错误告警（可选）**：`ALERT_WEBHOOK_WECOM_URL`、`ALERT_WEBHOOK_FEISHU_URL` 存**完整**群机器人 Webhook URL（含 query `key` / hook id）。**未配置或值为空则不告警**。Proxy 在 **`api_key_request_logs.status = error`** 且用量写入成功后，分别向已配置的 URL 发送一条**按错误类型归类**的文本摘要（企业微信 `msgtype=text`、飞书 `msg_type=text`）：首行含类别与优先级（如上游超时、供应商鉴权、限流、5xx、敏感内容拦截、请求/模型错误、路由配置），并分组展示影响用户、路由/协议、供应商、原始 `error_message`、处理建议与发生时间（UTC+8）；发送失败只打日志，不影响请求。键名常量见 `@octafuse/core` 导出 `ALERT_WEBHOOK_WECOM_URL_KEY` / `ALERT_WEBHOOK_FEISHU_URL_KEY`。

### `/admin/keys` 统一响应格式

所有 **`/admin/keys`** 与 **`/admin/keys/:id`**、**`/admin/keys/:id/logs`** 的 JSON 响应使用同一信封：

- 成功：`{ "success": true, "data": ... }`，部分接口另有 `message`、`total`、`page`、`page_size` 等字段。
- 失败：`{ "success": false, "message": "..." }`，HTTP 状态码 4xx/5xx。

若认证无效，在到达业务处理函数前返回 `{ "success": false, "message": "Unauthorized" }`（401）；权限不足返回 403。

---

<a id="admin-api-matrix"></a>

## Admin API 矩阵

逻辑分层：**Catalog**（供应商 → 模型 → 模型路由）、**Tenancy / Billing**（用户 / Key、`system_config` 中的配额相关项）、**Observability**（全站日志、按 Key 日志、分析聚合）。下列为 **Admin 应用** 对外 **`/api/admin/*`**（内部 **`/admin/*`**）的路径与主要数据表；外部调用方需持有对应资源权限。

| 路径 | 方法 | 主表 / 数据源 | 消费者 |
|------|------|----------------|--------|
| `/admin/users` | GET, POST | `users`（分页列表 / 按外部对幂等创建） | Admin UI、外部集成方 |
| `/admin/users/:id` | GET, PATCH, DELETE | `users`（`:id` 为 uuid 或 `ext:…` 外部路由，见下节） | Admin UI、外部集成方 |
| `/admin/users/:id/display-discounts` | GET | 该用户 `charged_cost_factors` 叠进公开目录 `discounts`（只返回已配置倍率的模型） | 外部集成方 |
| `/admin/users/:id/models` | GET | 按已保存倍率模拟 `GET /v1/models`（默认 `default,free` 文本模型，最多 40 条） | 管理后台 |
| `/admin/users/:id/keys` | GET, POST | `api_keys`（用户范围内） | Admin UI |
| `/admin/users/:id/keys/:keyId` | PATCH, DELETE | `api_keys` | Admin UI |
| `/admin/users/:id/logs` | GET | `api_key_request_logs`（按 `user_id`） | Admin UI |
| `/admin/users/:id/audit-logs` | GET | `user_audit_logs`（按 `user_id`） | Admin UI |
| `/admin/users/:id/budget/transition/preview` | POST | `users`（只读计算） | 外部集成方 |
| `/admin/users/:id/budget/transition` | POST | `users` + `user_audit_logs`（原子转换） | 外部集成方 |
| `/admin/users/:id/wallet/credit` | POST | `users.wallet_granted` + `user_audit_logs`（`wallet_credit`，`dedup_key` 幂等） | 门户加购、外部集成方 |
| `/admin/keys` | GET | `api_keys` **JOIN** `users`（分页列表；预算只读） | Admin UI、外部集成方 |
| `/admin/keys` | POST | `api_keys`（+ 可能 `users`） | 外部集成方、运维脚本 |
| `/admin/keys/:id` | GET | `api_keys` **JOIN** `users` | 外部集成方、Admin UI |
| `/admin/keys/:id` | PATCH, DELETE | `api_keys` | Admin UI、外部集成方 |
| `/admin/keys/:id/logs` | GET | `api_key_request_logs`（Key 范围，分页） | 外部集成方、Admin UI |
| `/admin/providers` | GET, POST, GET/PATCH/DELETE `/:id` | `providers`（单键 `api_key` + `status`；列表脱敏，附带 `kind_labels` 与顶层 `kind_labels_by_kind`） | Admin UI |
| `/admin/providers/:id/api-key` | GET | `providers.api_key` 明文揭示；需要 `providers.read` 和 `providers.secrets.read` | Admin UI |
| `/admin/providers/:id/quota` | GET | 按 `kind` 实时查询上游余额 / 周期额度；不落库、不回显密钥 | Admin UI |
| `/admin/providers/import/catalog` | GET | 供应商目录模板摘要（无密钥） | Admin UI |
| `/admin/providers/import` | POST | 请求体 `{"ids":["0","1",…],"locale":"zh"}`：catalog 键（非 provider id）；每次导入新增 `providers` 行（UUID id；`kind` 为模板英文名；`name` 按 `locale` 取中文或英文目录名称；介绍不入库；同一 `kind` 下同名自动后缀）；占位 API Key，须在 Admin 中替换 | Admin UI、运维脚本 |
| `/admin/models` | GET, POST, GET/PATCH/DELETE `/:id` | `models`（含可选 `route_policy`），`model_tags` | Admin UI |
| `/admin/providers/sync/diff` | GET | 各 Provider 与当前供应商目录模板的差异报告：按 `kind` 分组，逐字段（`endpoints.<protocol>`）列出新增 / 变更 / 仅本地有。`note` 不参与比对。另列出 `kind` 已不在模板中的 provider（`orphans`） | Admin UI |
| `/admin/providers/sync/apply` | POST | 请求体 `{"items":[{"provider_id","fields":["endpoints.openai",…]}]}`：服务端重算差异，只把选中的端点写成官方值；不写 `note` / `api_key` / `status` / `name` / `kind` | Admin UI |
| `/admin/models/sync/diff` | GET | 各 Model 与当前模型目录的差异报告：按厂商分组，逐字段（`display_name`、`vendor`、`context_window`、`max_tokens`、`released_at`、`input_modalities`、`output_modalities`、`pricing_profile`）列出新增 / 变更。`note` 不参与比对。价格按 `BILLING_CURRENCY` 取目录价并逐叶子路径对比。目录里没有的自建模型、目录未给出的字段不参与 | Admin UI |
| `/admin/models/sync/apply` | POST | 请求体 `{"items":[{"model_id","fields":["pricing_profile",…]}]}`：服务端重算差异，只把选中字段写成官方值（经 `updateModelService`，路由价格覆盖时段对齐照常执行）；不写 `note` / `tags` / `metadata` / `route_policy` | Admin UI |
| `/admin/models/import/catalog` | GET | OctaFuse 模型目录可选项摘要（不含完整 `pricing_profile`）。可选 `vendor` 查询参数按厂商加载（未知厂商返回 `400`）；目录不可用时返回 `503` | Admin UI |
| `/admin/models/import` | POST | 请求体 `{"ids":["…"]}`：仅导入指定预设 → `models`（按 `BILLING_CURRENCY` 选用 USD/CNY 价；**同 id 不覆盖**，记入 `skipped_existing`；**不**写入 `model_tags`） | Admin UI、运维脚本 |
| `/admin/routes` | GET（`?model_id=&provider_id=`）, POST, GET/PATCH/DELETE `/:id` | `model_surfaces`、`route_pools`、`model_routes`（Surface → Pool → Target） | Admin UI |
| `/admin/routes/options` | GET | 路由编辑候选：可选模型、可选供应商（含协议能力与官网 `catalog_models` 候选）及 `globalRouteStrategy`（权限 `routes.read`） | Admin UI |
| `/admin/routes/pools/:poolId` | PATCH | `route_pools.strategy` / `tier_strategies` / `sticky_routing`（Pool 策略与 Provider 粘性） | Admin UI |
| `/admin/routes/pools/:poolId/sticky/bindings/summary` | GET | 活跃粘性绑定按 target 聚合（epoch 有效且未过期） | Admin UI |
| `/admin/routes/pools/:poolId/sticky/bindings` | GET | 分页列出当前粘在 Provider 上的用户（可按 `route_target_id` 筛选） | Admin UI |
| `/admin/routes/pools/:poolId/sticky/bindings/lookup` | GET | 按 `user_id` / `email` + surface 上下文反查单用户绑定 | Admin UI |
| `/admin/routes/pools/:poolId/sticky/bindings/:affinityHash` | DELETE | 强制解绑（不校验 `binding_token`） | Admin UI |
| `/admin/routes/pools/:poolId/sticky/reset` | POST | bump `sticky_epoch`，使本 pool 全部绑定失效 | Admin UI |
| `/admin/playground` | POST | Routes：`routeId` 或 `routeDraft` 直连上游；Tools：`toolId`+`provider` 读 catalog 直连引擎（均可测、不计费、不写日志、无 failover） | Admin UI、运维联调 |
| `/admin/oauth/apps`、`/:id`、`/:id/revoke` | GET, POST, PATCH, DELETE | `oauth_apps` + `oauth_access_tokens` 统计；应用目录与按应用撤销（`mcp.read` / `mcp.write`；`/:id/revoke` 的 `none` 配 `client_name` 撤销「未归属」一组） | Admin UI |
| `/admin/oauth/apps/:id/clients` | POST | 为应用签发手工客户端（body 可选 `client_name`、`redirect_uris`），响应含一次性 `client_secret` | Admin UI |
| `/admin/oauth/clients` | GET | `oauth_clients`（可按 `app_id`、`registration_method`（`dcr` / `manual` / `cimd`）筛选；不返回 secret 哈希，只返回 `has_client_secret`） | Admin UI |
| `/admin/oauth/clients/:clientId`、`/:clientId/secret` | PATCH, DELETE, POST | 仅手工客户端：改名称 / 回调规则、删除（先撤销其授权）、重置 secret（响应含新的一次性 `client_secret`） | Admin UI |
| `/admin/oauth/authorization-requests/:id`、`/:id/accept`、`/:id/reject` | GET, POST | `oauth_authorization_requests`；同意页读取请求、提交决定（读取 `mcp.read`，提交 `mcp.write`；`accept` 的 body 为 `{"user_id"}`，响应 `{"redirect_uri"}`） | 门户同意页 |
| `/admin/oauth-access-tokens`、`/revoke`、`/cleanup`、`/:id/revoke` | GET, POST | `oauth_access_tokens`（列表支持 `app_id`、`client_name`、`status=active、renewable、expired、revoked`） | Admin UI |
| `/admin/mcp-servers` | GET, POST | `mcp_servers`（列表脱敏 URL 与鉴权头） | Admin UI |
| `/admin/mcp-servers/:id` | GET, PATCH, DELETE | `mcp_servers`（`pricing` 为服务默认按次价格） | Admin UI |
| `/admin/mcp-servers/:id/reveal` | GET | 明文 URL 与鉴权头；需要 `mcp.read` 和 `mcp.secrets.read` | Admin UI |
| `/admin/mcp-servers/:id/test` | POST | 只执行上游 `initialize` | Admin UI |
| `/admin/mcp-servers/:id/sync` | POST | 拉取目录并返回新增、变更、移除差异；新条目默认停用 | Admin UI |
| `/admin/mcp-servers/:id/items/status` | POST | 批量 `enabled` / `disabled` | Admin UI |
| `/admin/mcp-servers/:id/items/:itemId` | PATCH | `{ pricing }` 设置工具按次价格（`v=2`、`unit=request`、`standard`、`chargedFactor`、`meteredFactor`、空 `config`；兼容 v1 独立单价），整组替换服务价格；`null` 恢复服务默认价格 | Admin UI |
| `/admin/mcp-servers/:id/items/accept` | POST | 批量接受待发布定义：`{ "ids": [...] }`，返回 `{ accepted, skipped }`；已不在待审状态、已移除或不存在的 id 计入 `skipped`，不会报错 | Admin UI |
| `/admin/mcp-servers/:id/items/:itemId/accept` | POST | 接受已启用条目的待发布定义 | Admin UI |
| `/admin/stats` | GET | 多表聚合（含 `api_key_request_logs`、`api_keys` 等） | Admin UI |
| `/admin/config` | GET, PUT | `system_config`（含 `ROUTE_STRATEGY`、`USER_CHARGED_COST_FACTOR_MODE`；无 `config.secrets.read` / `rest.secrets.read` 时敏感配置与 `*_CATALOG` 凭据字段返回 `••••••••`） | Admin UI |
| `/admin/rest-services` | GET, PUT | `system_config` 中 REST 工具配置键（`rest.read` / `rest.write`，无 `rest.secrets.read` 时凭据字段返回 `••••••••`） | Admin UI |
| `/admin/access-keys`、`/:id`、`/:id/secret`、`/:id/rotate`、`/:id/revoke` | GET, POST, PATCH | `admin_api_keys`；仅浏览器会话（Console 或具备 `admin_keys.*` 的员工），同源写请求 | Admin UI |
| `/admin/business-timezone` | GET | `system_config.BUSINESS_TIMEZONE` | Admin UI（Provider 首屏加载） |
| `/admin/maintenance` | GET（`config.read`）, PUT（`config.write`） | `system_config.MAINTENANCE_MODE`；见下文「维护模式」 | Admin UI、数据迁移、运维脚本 |
| `/admin/updates` | POST（仅控制台浏览器会话、`config.write`） | 旧接口返回升级客户端提示，不执行安装；保留同源校验 | 控制台超管 |
| `/admin/updates/prepare`、`/admin/updates/:updateId/install` | POST（仅控制台浏览器会话、`config.write`） | 按当前部署执行准备和明确确认后的安装 | 控制台超管 |
| `/admin/updates/status` | GET（`config.read`） | 控制台及 Docker 固定专用工具密钥可读；`check=true` 仅控制台可用 | 版本菜单、工具容器 |
| `/admin/request-logs` | GET | `api_key_request_logs`（**GlobalLogs**，多条件筛选分页） | Admin UI |
| `/admin/request-logs/filter-options` | GET | 模型、供应商（含 `kind` / `kind_labels`）、`kind_labels_by_kind`、路由组与 MCP 筛选项 | Admin UI |
| `/admin/request-logs/summary` | GET | `api_key_request_logs`，按维度精确汇总条数、Token 与四项金额 | 外部集成方（门户对账） |
| `/admin/budget-audit-logs` | GET | **`user_audit_logs`**（左联 **`users`** 取 `email` 等，多维筛选分页） | Admin UI |
| `/admin/analytics/provider-options` | GET | 存活供应商（`id`、`name`、`kind`、`kind_labels`）与目录全量 `kind_labels_by_kind` | Admin UI |
| `/admin/analytics/models` | GET | `api_key_request_logs`，可选联 `model_tags` | Admin UI |
| `/admin/analytics/providers` | GET | `api_key_request_logs`，按 Provider 聚合 | Admin UI |
| `/admin/analytics/users` | GET | `api_key_request_logs`，左联 **`users`**（用户维度） | Admin UI |
| `/admin/analytics/keys` | GET | `api_key_request_logs`，按 `api_key_id` 聚合（需 `user_id`） | 外部集成方、Admin UI |
| `/admin/analytics/reliability` | GET | `api_key_request_logs` | Admin UI |

`POST /admin/playground` 的 `routeId`、`routeDraft`、`toolId` 三选一。路由编辑器「快速测试」使用 `routeDraft`，包含 `model_id`、`provider_id`、`provider_model_name`、`request_protocol`、`request_operation`、`upstream_protocol`、`upstream_operation`、`adapter` 与可选的 `custom_params`（JSON 对象或字符串）；`body` 为测试请求对象。草稿只在本次请求中生效，不创建或更新路由，供应商端点与密钥仍从服务端读取。响应、流式输出及 `x-playground-*` 调试头与 `routeId` 模式一致；实时 WebSocket 仍使用已保存的 `routeId`。

说明：**GlobalLogs**（`/admin/request-logs`）与 **KeyScopedLogs**（`/admin/keys/:id/logs`）互补；**UserScopedLogs**（`/admin/users/:id/logs`）按 `user_id` 拉全量请求历史。**全局审计列表**（`/admin/budget-audit-logs`，表为 **`user_audit_logs`**）记录预算与用户/密钥生命周期事件，与请求日志正交。各类审计行何时产生（含高频 `usage_charge`）见 [`../reference/user-audit-logs.md`](../reference/user-audit-logs.md)。**数据模型总览**见 [`../architecture/user-keys-data-model.md`](../architecture/user-keys-data-model.md)。

<a id="admin-vs-proxy-catalog"></a>

### 与 Proxy `GET /catalog/models` 的区别

名称里虽都有 “catalog / models”，但 **Admin 不提供** Proxy 上的公开 discovery 接口；下列三者勿混用：

| 接口 | 部署 | 鉴权 | 数据含义 |
|------|------|------|----------|
| **`GET /catalog/models`**（Proxy） | `GATEWAY_URL` | 无 | **运行时**可调用模型 + `protocols` / `protocols_by_group` / `inbound`（由 active `model_routes` 聚合） |
| **`GET /admin/models`** | Admin `/api/admin/*` | Console Session 或 `models.read` | 库内 **全部**模型 CRUD 列表（含 tags、路由计数；**不**含按 route 的协议聚合） |
| **`GET /admin/models/import/catalog`** | Admin | Console Session 或 `models.read` | 当前模型目录的模板摘要，供导入 UI 勾选 |

供应商和模型的导入、同步默认读取官网目录。镜像设置和缓存行为见[目录数据来源](../reference/provider-import-presets.md#数据来源)。

门户 / 公开站应使用 Proxy **`GET /catalog/models`**，详见 [用户接口 · 公开模型目录](./user.md#公开模型目录catalog-discovery)。用户个性化折扣用 **`GET /admin/users/:id/display-discounts`** overlay。门户仍走 Catalog + display-discounts；Agent 拉列表不再计入 RPM。Agent 与兼容客户端默认仍用 **`GET /v1/models`**（需用户 Key，默认 `default,free` route group）。

---

<a id="admin-maintenance"></a>

## 版本更新（`/admin/updates`）

外部路径为 `/api/admin/updates` 和 `/api/admin/updates/status`。支持按 [Docker 更新接入](../../operators/deployment/docker-update.md) 配置的多节点 Swarm + PostgreSQL/MySQL，以及按 [Cloudflare 更新接入](../../operators/deployment/cloudflare-update.md) 配置的双 Worker + 原 D1，默认关闭。Docker 每套独立数据库部署分别登录、更新本套，需显式声明 `independentDatabase: true`；发现当前 Swarm 的其他同库 Service 时拒绝更新，外部同库写入者仍需运维排除。Swarm 基线仍需要共享 RPM 迁移，更新占用和进度改用本套 manager 的共享实际目录，不新增更新控制表；后台/入口/执行器固定在指定 manager，目录不自动跨机接管。Cloudflare 控制记录仍在原 D1。

状态增加 `deploymentMode`、`executionProvider`、`manualUpdateUrl` 和 `capabilities`，由服务端选择执行器，浏览器不能指定目标账号或执行命令。Cloudflare 准备完成返回 `preparationLevel:uploaded`；使用原 D1 中受保护的内部控制记录，准备执行和安装各自排他占用，ready 不持锁。记录不通过普通配置接口读写。Cloudflare 执行身份使用独立签名内部接口，普通集成密钥不能发起安装或作为执行回调。

内部 `/api/internal/updates/{heartbeat,poll,claim,checkpoint,intent,operation-result,confirm,observe,pause,complete,recover,reconcile,archive}` 仅接受固定动作的签名请求，校验实例、固定执行器、executionId、epoch 和修订号，不属于具名 Admin API Key 契约。后台 `/api/internal/update-health` 和代理 `/internal/update-health` 使用不同签名密钥读取各自原库绑定，未授权返回 403。原公开 `/health` 语义不变。

写接口仅接受 `console` 浏览器会话并执行原始同源校验；员工即使拥有全部权限也不能准备或安装更新。两阶段接口为：

- `POST /admin/updates/prepare`：请求 `{updateId,targetVersion}`，Docker 下载镜像，Cloudflare 构建并上传版本；不启维护或运行实际迁移，返回 `202 {success:true,data:{updateId,state}}`。
- `POST /admin/updates/:updateId/install`：Swarm 请求 `{strategy:"swarm-start-first",installationConfirmed:true,backupConfirmed:true,rollingConfirmed:true,preparedFingerprint}`；Cloudflare 请求 `{strategy:"workers-gradual",installationConfirmed:true,backupConfirmed:true,gradualConfirmed:true,preparedFingerprint}`。要求有效 ready 记录，重新取锁、校验准备指纹与平台制品后启动安装，返回 202。同编号安装重复提交不执行第二遍。
- `POST /admin/updates/:updateId/recovery-authorizations`：Cloudflare 控制台提交动作、原任务修订、报告摘要和执行身份；换执行器须确认停旧并逐项核实未知操作。同执行者只允许观察／续跑。授权10分钟有效，由 CLI 消费，不在浏览器发布。
- `POST /admin/updates/:updateId/cancel`：仅取消尚未被领取的 Cloudflare queued，和领取进行 CAS 竞争；不取消已执行任务。
- 原 `POST /admin/updates` 返回 `409 UPDATE_CLIENT_UPGRADE_REQUIRED`，要求刷新客户端，不能通过旧一键接口跳过安装确认。

UUID 必须合法；准备目标为比当前版本更新的官方稳定版。准备完成有效期 24 小时，进入 ready 后释放准备锁。Swarm 返回 `strategy:swarm-start-first`，遇人工维护拒绝安装，不接管；Cloudflare 返回 `strategy:workers-gradual`，同样拒绝人工维护，不自动接管。准备及安装写路由精确豁免维护写冻结，不放开其他接口。

`GET /admin/updates/status` 要求 `config.read`，且主体为控制台或接入文件对应的专用工具密钥；普通员工和其他集成密钥拒绝。`?check=true` 仅控制台可用，显式检查官方稳定版本，普通轮询不访问 GitHub。`?updateId=<UUID>` 查询指定编号，不存在返回 404，缺失或损坏的状态返回 `UPDATE_RESULT_UNKNOWN`，不会拿上一笔结果代替。

状态 `data` 包含 `enabled`、当前进程的 `adminVersion`、`availableRelease:{version,url,publishedAt?}|null`、`checkedAt`、`lastAttemptAt`、`retryAfterSeconds`、`checkError`、`locked`、`activeUpdateId`、`update|null`。更新记录含 `state:running|ready|succeeded|failed`、展示用 `step`、`maintenanceState:enabled|disabled|unknown`、时间、脱敏错误及少量执行证据。ready 表示准备完成、尚未安装，记录包含 `preparedFingerprint`、`expiresAt`，Docker 可含内部计划 `pendingFiles`；弹窗不展示迁移数量或文件，ready 不能触发成功刷新。检查失败保留上次发布信息；`enabled` 表示本部署接入可用性。响应设置 `Cache-Control:no-store`，不返回密钥或展开的部署配置。

主要错误为 `400 UPDATE_INVALID_REQUEST`、`403 ADMIN_PERMISSION_DENIED`、`409 UPDATE_NOT_AVAILABLE` / `UPDATE_IN_PROGRESS` / `UPDATE_MAINTENANCE_TAKEOVER_REQUIRED` / `UPDATE_PREPARATION_REQUIRED`、`503 UPDATE_MAINTENANCE_ENABLE_FAILED` / `UPDATE_START_FAILED`。冲突或启动结果不确定时可附 `updateId`，浏览器应查询原编号，不重复生成编号发起。

更新持锁期间，维护 GET 增加 `update_owned:true`。维护 PUT 的竞争修改返回 `409 UPDATE_OWNS_MAINTENANCE`。Swarm 工具不写维护，没有专用密钥写维护的例外；新增步骤 `rolling_proxy`、`rolling_admin`、`observing` 表示逐服务发布和观察。Cloudflare 仍使用签名内部维护动作和同一 D1 条件事务，普通维护 PUT 不能接管工作流占用。异常占用核验实际任务、迁移和数据库后人工处理，状态不明不重跑迁移。

## 维护模式（`/admin/maintenance`）

开启后，Proxy 对推理入口返回 **503** + `Retry-After`（错误码 `gateway.maintenance`），并可选同时冻结 Admin 的写接口。数据迁移的核心切换用它冻结写入；它也可单独用于任何维护窗口。运维说明见 [维护模式](../../operators/maintenance-mode.md)，客户端看到的响应见 [错误码](./error-codes.md)。

状态存在 `system_config.MAINTENANCE_MODE`（JSON 文本，无 schema 迁移）。`PUT /admin/config` 不接受这个键，一律走本接口，避免写入未经校验的值。

### `GET /admin/maintenance`

需要 `config.read`。直接读库（不走缓存），返回当前状态：

```json
{
  "success": true,
  "data": {
    "config": {
      "enabled": true,
      "message": "",
      "messages": { "en": "Back in about {minutes} minutes", "zh": "维护中，预计 {minutes} 分钟后恢复" },
      "expected_end_at": "2026-10-25T05:30:00.000Z",
      "block_admin_writes": true
    },
    "effective_message": "维护中，预计 29 分钟后恢复",
    "remaining_minutes": 29,
    "retry_after_seconds": 300,
    "propagation_seconds": 5
  }
}
```

关闭时 `effective_message`、`remaining_minutes`、`retry_after_seconds` 为 `null`。`propagation_seconds` 是各 Proxy 节点读取配置的缓存上限，即开关最迟多久后全网生效。

### `PUT /admin/maintenance`

需要 `config.write`。整体覆盖当前状态，请求体：

| 字段 | 说明 |
|------|------|
| `enabled` | **必填**，布尔。`false` 时其余字段忽略，库里只留 `{"enabled":false}` |
| `message` | 默认提示，≤500 字符，可含 `{minutes}`；空则用内置文案 |
| `messages` | `{ "<语言>": "<提示>" }`，键如 `zh`、`en`、`zh-CN`，按请求的 `Accept-Language` 先精确后主语言匹配 |
| `duration_minutes` | 预计时长（分钟，> 0，≤ 10080），由**服务端**按当前时间折算成 `expected_end_at` |
| `expected_end_at` | ISO 8601 绝对时间；与 `duration_minutes` 二选一，同时给返回 400 |
| `block_admin_writes` | 默认 `true`：冻结期间 Admin 写接口返回 503 |

文案选择顺序：`messages` 匹配 → `message` → 内置文案（`Accept-Language` 首选 `zh*` 用中文，其余用英文）。模板含 `{minutes}` 但没有预计时间时，退回不带时间的内置文案，不会出现"预计  分钟"。

### Admin 写冻结

`block_admin_writes` 为真时，除 `GET` / `HEAD` / `OPTIONS` 外的 Admin 请求返回 `503`（`{ "success": false, "message": "...", "code": "gateway.maintenance" }` + `Retry-After`）。**不受影响**：`/admin/maintenance`（否则无法解除）、`/admin/access-keys/*`（迁移要临时签发密钥）、`/admin/playground/*`。门户的开通用户、加额请求会收到 503，应自行重试；加额有 `dedup_key` 幂等，重试不会重复加。读取配置失败时 Proxy 与 Admin 都 **fail-open**，宁可继续服务，也不因配置读取故障冻结全网。

---

## Users（`/admin/users`）

`:id` 路径参数支持：

- 网关 **`users.id`**（UUID）；
- 或 **`ext:`** 前缀的外部身份路由（与 `parseAdminUserRouteId` 一致）：
  - **`ext:<urlencode(system)>/<urlencode(external_user_id)>`**（`/` 分隔）；
  - 或 **`ext:<urlencode(system)>\u001F<urlencode(external_user_id)>`**（ASCII **0x1F** 单元分隔符；**推荐**，避免 `external_system` 本身含 `/` 时与分隔符混淆）。

### `GET /admin/users`

分页列出用户；查询参数：

| 参数 | 说明 |
|------|------|
| `page` / `page_size` | 分页，默认 `1` / `20`，`page_size` 最大 `100` |
| `email` | 可选，模糊匹配 `users.email` |
| `external_system` / `external_user_id` | 可选，精确匹配外部对 |
| `max_budget` | 可选：`positive` \| `zero_or_negative` \| `null` |
| `status` | 可选，精确匹配 `users.status` |
| `sort` | 可选，白名单：`budget_spent` \| `budget_reset_at` \| `created_at`；默认 `created_at` |
| `order` | 可选：`asc` \| `desc`；默认 `desc`。与 `sort` 均在服务端 `ORDER BY`（分页全局有效） |

非法 `sort` 或 `order` 返回 **`400`**，body 含 `message`（例如 `Invalid sort; allowed: budget_spent, budget_reset_at, created_at`）。

`budget_reset_at` 排序时 NULL 规则：`asc` → `NULLS LAST`，`desc` → `NULLS FIRST`（与 Keys 列表一致）。

响应：`{ success, data: [...], total, page, page_size }`；列表行含 **`active_keys_count`**（激活中的 API Key 数）、**`keys_count`**（该用户全部 API Key 数，含已吊销）、**`rate_limit`**（用户层 JSON，与 Key 同形状：`{"rpm": n}` 或 `null`）等（与实现 `AdminUserListItem` 对齐）。

### `POST /admin/users`

按 **`(external_system, external_user_id)`** 幂等创建（若已存在则返回已有用户）；无外部对时每次新建随机 uuid 用户。请求体至少含 **`email`**；可选 `budget_max`、`budget_base`、`budget_period`、`metadata`、`charged_cost_factors` 等（与 `AdminUserCreateInput` 对齐）。外部对须同空或同非空。

`charged_cost_factors` 为 `{ "<models.id>": number | { "<route_group>" | "*": number } }`（倍率 ≥ 0）。数字覆盖该模型全部分组；对象先按本次 route group 匹配（trim 后小写），未命中再用 `"*"`。仅含 `"*"` 的对象写入时折叠成数字。`null` 或 `{}` 表示清空。未知目录模型 ID、未知 route group（`"*"` 除外，且须是该模型已有路由的分组）、负数或非对象会返回 **400**。创建后可在管理后台用户详情的用户专属倍率中按模型和路由组维护。

### `GET /admin/users/:id`

用户详情（`getUserInfo`：含预算列、外部身份、`charged_cost_factors` 对象或 `null`、`rate_limit` 等；周期型预算可能触发懒重置）。**不含**密钥列表；枚举密钥请用 **`GET /admin/users/:id/keys`**。用户列表行（`GET /admin/users`）含 **`active_keys_count`**、**`keys_count`**，以及与详情相同的 **`rate_limit`** 与 `charged_cost_factors`（对象或 `null`）。

### `GET /admin/users/:id/display-discounts`

只读：把该用户 `charged_cost_factors` 按全局 `USER_CHARGED_COST_FACTOR_MODE` 叠进公开目录同款 `discounts`（官方时段 × 代表路由 Charged，再按 route group 叠用户倍率）。每个分组的查找顺序是具体分组、`"*"`、模型级数字；没有命中的分组保持目录折扣。需 **`users.read`**。**只返回至少有一个分组配置了倍率的模型**；未配置时 `data` 为空数组。不计入用户 API Key / 用户合计 RPM。

可选 query：`route_groups`（CSV，大小写不敏感）。省略或空 → 全部 active 路由组（与 `GET /catalog/models` 相同，**不是** `/v1/models` 的 `default,free` 默认）。

响应：`{ success, data: [{ id, discounts }] }`。`discounts` 形状与 `GET /catalog/models` / `GET /v1/models` 的 `discounts` 相同。不要用 **`GET /admin/models`**（运维 CRUD，无展示折扣）。

公开目录用 `GET /catalog/models`，用户个性化折扣用本接口 overlay；Agent 仍用用户 Key 的 `GET /v1/models`。

### `GET /admin/users/:id/models`

只读预览：按该用户**已保存**的 `charged_cost_factors` 组装与 Proxy `GET /v1/models` 相同的列表折扣。不调用 Proxy，不使用用户 API Key，不计入 RPM。需 **`users.read`**。未配置用户倍率时仍返回目录折扣，便于对照 Agent 看到的 `catalog_factor`、`route_factor`、`composite_factor`。

Query 与 `/v1/models` 对齐：

| 参数 | 默认 | 说明 |
|------|------|------|
| `route_groups` | `default,free` | CSV，大小写不敏感 |
| `kind` | `llm` | `llm` \| `image` \| `audio` \| `all` |
| `model` | 空 | 按模型 ID 或展示名包含匹配；空则按目录顺序返回 |

单次最多 40 条。响应 `{ success, data: { object: "list", data, preview } }`。`data.data[]` 的 `model_info.discounts` 与 `/v1/models` 相同；`preview` 含 `user_charged_factor_mode`、实际采用的 `route_groups` / `kind`，以及是否 `truncated`。不含 `inbound`。

### `PATCH /admin/users/:id`

更新邮箱、预算计划、`status`、`metadata`（合并或 `metadata_replace`）、外部身份对、`charged_cost_factors`（对象或 `null`，校验规则与创建相同）、`wallet_granted` / `wallet_spent`（永久额度绝对值，运维修正）、`rate_limit`（用户层 JSON，与 Key 同形状；`null` 表示该层不限）等。仅改用户计费倍率时，审计 `reason_code` 为 `admin_patch_charged_cost_factors`；仅改用户限流时为 `admin_patch_rate_limit`；仅改永久额度绝对值时为 `admin_patch_wallet`（周期额度同时变化时仍为 `admin_patch_budget`）。**密钥级字段不可在此修改**（密钥 `rate_limit` 走 `PATCH /admin/keys/:id`）。加购增量请用下方 **`wallet/credit`**，不要把金额加进 `budget_max`。

`users.rate_limit` 是该用户**所有 Key 合计**的共享池，不会复制到新建 Key，也不要求 `key.rpm <= user.rpm`。只限制某一把钥匙时，只写该 Key 的 `rate_limit`，用户层保持 `null`。Key 层与 User 层的 `rpm` 都是从当前时刻回溯 60 秒的滚动窗口，不是 UTC 自然分钟。

用于**绝对值**设置、运维修正、取消/到期回收等不依赖当前预算快照的变更。若需基于当前 `budget_max/budget_spent` 计算结转并原子写入，请使用下方 **`budget/transition`**。

### `POST /admin/users/:id/budget/transition/preview`

只读预览预算转换，不写库。请求体（`AdminBudgetTransitionInput`）：

| 字段 | 必填 | 说明 |
|------|------|------|
| `target_budget_base` | 是 | 新周期基础额度（数值，≥ 0） |
| `budget_period` | 是 | `none` \| `daily` \| `weekly` \| `monthly` |
| `budget_reset_at` | 否 | 下次重置时间（ISO UTC）；缺省按 `budget_period` 推算 |
| `carryover_strategy` | 否 | `remaining_or_overage`（默认）或 `none` |
| `reset_spent` | 否 | 是否将 `budget_spent` 归零，默认 `true` |
| `metadata` | 否 | JSON 对象，merge 进 `users.metadata`（仅 apply 时写入） |
| `reason` | 否 | 审计 `reason_text`（仅 apply 时写入） |

`remaining_or_overage` 计算：`carryover = budget_max - budget_spent`，`next_budget_max = target_budget_base + carryover`（`carryover` 可为负，表示超额抵扣）。

响应：`{ success, data: { before, after, carryover } }`，其中 `before/after` 含 `budget_max`、`budget_base`、`budget_spent`、`budget_period`、`budget_reset_at`。

### `POST /admin/users/:id/budget/transition`

原子应用上述转换并写入 `user_audit_logs`（`eventType=admin_adjust`，`reasonCode=budget_transition`）。请求体与 preview 相同（`metadata`/`reason` 在 apply 时生效）。

响应：`{ success, message, data: { transition: { before, after, carryover }, user: <getUserInfo> } }`。换档只动周期额度，永久额度不变。

### `POST /admin/users/:id/wallet/credit`

永久额度增量加额（门户加购、注册赠额、退款扣回）。请求体：

| 字段 | 必填 | 说明 |
|------|------|------|
| `amount` | 是 | 非零数字；负值用于退款扣回 |
| `kind` | 是 | `topup` \| `signup_bonus` \| `admin_adjust` \| `refund` |
| `external_ref` | 是 | 写入 `user_audit_logs.dedup_key`；同一用户同一引用重放不重复加额 |
| `reason` | 否 | 审计 `reason_text` |

响应：`{ success, data: { status: "applied" \| "duplicate", walletGranted, walletSpent, walletBalance } }`。加额流水用现有 `GET /admin/budget-audit-logs?user_id=&event_type=wallet_credit`，不另建端点。

### `DELETE /admin/users/:id`

物理删除用户；**级联删除**其 **`api_keys`**。`user_audit_logs.user_id` 按迁移为 **`ON DELETE SET NULL`**，历史审计保留。

### `GET /admin/users/:id/keys` / `POST /admin/users/:id/keys`

列出或在该用户下新建密钥（`POST` 体：`name`、`metadata`、`reason` 等）。响应与全局 `POST /admin/keys` 一致（返回明文 `key` 一次）。

### `PATCH /admin/users/:id/keys/:keyId` / `DELETE ...`

与全局 **`PATCH/DELETE /admin/keys/:id`** 语义一致，但限定密钥属于该用户。

### `GET /admin/users/:id/logs`

分页返回该 **`user_id`** 的 `api_key_request_logs`。

| 查询参数 | 说明 |
|----------|------|
| `page` | 默认 `1` |
| `page_size` | 默认 `20`，最大 `100` |
| `status` | 可选，精确匹配 |
| `api_key_id` | 可选；限定该用户下的一把 Key。不属于该用户则 `404` |

### `GET /admin/users/:id/audit-logs`

分页返回该用户的 **`user_audit_logs`**（仅 `user_id` 范围）。

---

## 列出 API Keys

分页列出 Key；预算与邮箱来自 **`JOIN users`**（只读）。支持按 **`users.email`** 模糊筛选与 **`user_id`** 精确筛选。

### 请求

```
GET /admin/keys?page=1&page_size=20&email=&user_id=
```

### 查询参数

| 参数 | 说明 |
|------|------|
| `page` | 页码，默认 `1` |
| `page_size` | 每页条数，默认 `20`，最大 `100` |
| `email` | 可选，对 **`users.email`** 模糊匹配（响应字段仍为 `user_email`） |
| `user_id` | 可选，精确匹配 `api_keys.user_id` |
| `sort` | 可选，白名单：`budget_spent` \| `budget_reset_at` \| `created_at`；默认 `created_at` |
| `order` | 可选：`asc` \| `desc`；默认 `desc`。与 `sort` 均在服务端 `ORDER BY`（分页全局有效） |

非法 `sort` 或 `order` 返回 **`400`**，body 含 `message`（例如 `Invalid sort; allowed: budget_spent, budget_reset_at, created_at`）。

`budget_spent` / `budget_reset_at` 排序列来自 JOIN 的 **`users`**；`created_at` 来自 **`api_keys`**。`budget_reset_at` 的 NULL 规则：`asc` → `NULLS LAST`，`desc` → `NULLS FIRST`。

### 响应

```json
{
  "success": true,
  "data": [
    {
      "id": "uuid",
      "key": "sk-...",
      "user_id": "string",
      "user_email": "user@example.com",
      "budget_max": 100,
      "budget_base": 100,
      "budget_spent": 0,
      "budget_period": "monthly",
      "budget_reset_at": "2024-02-01T00:00:00.000Z",
      "status": "active",
      "metadata": null,
      "created_at": "...",
      "updated_at": "..."
    }
  ],
  "total": 120,
  "page": 1,
  "page_size": 20
}
```

---

## 创建 API Key

每次调用在 `api_keys` 中 **新建一行**（同一用户可有多把 **active** 密钥）。预算与邮箱在 **`users`** 表上维护，请使用 **`PATCH /admin/users/:id`**，**不要**在创建或更新 Key 的请求体中携带预算或 `user_email` 字段。

### 请求

```
POST /admin/keys
```

### 请求体（二选一关联用户）

**路径 A — 已有网关用户**

| 字段 | 必填 | 说明 |
|------|------|------|
| `user_id` | 是 | 网关 `users.id`（须已存在） |
| `name` | 否 | 密钥显示名 |
| `metadata` | 否 | JSON **对象**或可解析为对象的 JSON **字符串**；写入该 Key 行 |
| `reason` | 否 | 写入本次新建密钥的 `key_created` 审计 `reason_text` |

**路径 B — 按外部身份匹配或创建用户后再建密钥**

| 字段 | 必填 | 说明 |
|------|------|------|
| `external_system` | 是 | 与 `external_user_id` 成对；上游产品 / 租户标识 |
| `external_user_id` | 是 | 上游用户标识 |
| `email` | 是 | **新建**用户时写入 `users.email`；若外部对已存在则 **不会**用本次 email 覆盖库中已有邮箱 |
| `name` | 否 | 密钥显示名 |
| `metadata` | 否 | 同上 |
| `reason` | 否 | 同上 |

路径 B 新建用户时，服务端为该用户写入默认预算：`budget_max = 0`、`budget_period = none` 等；后续请在 **Users** 管理接口中调整计划。

`user_id` 与「`external_system` + `external_user_id`」不得混用为不完整组合（例如仅 `external_system` 无 `external_user_id` 会 **400**）。

### 审计 `reason`（POST）

仅当本次在库中 **新建** `api_keys` 行时，`reason`（若提供）进入对应 `key_created` 审计的 `reason_text`。

### 响应

```json
{
  "success": true,
  "message": "Key created successfully",
  "data": {
    "key": "sk-xxx...",
    "key_id": "uuid",
    "user_id": "string"
  }
}
```

> **明文 `key`** 仅在本次响应中返回完整值；客户端须立即保存。列表与详情接口中的 `key` 为掩码或存储形态，不应依赖再次取回明文。

### 示例（已有用户）

```bash
curl -X POST http://localhost:8789/api/admin/keys \
  -H "Authorization: Bearer sk-admin-xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "user_id": "550e8400-e29b-41d4-a716-446655440000",
    "name": "integration-ci",
    "metadata": {"env":"staging"},
    "reason": "provision-from-billing"
  }'
```

### 示例（外部身份）

```bash
curl -X POST http://localhost:8789/api/admin/keys \
  -H "Authorization: Bearer sk-admin-xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "external_system": "my-saas",
    "external_user_id": "acct_123",
    "email": "user@example.com",
    "name": "default-key"
  }'
```

### 在指定用户下创建（Admin UI 常用）

当已掌握 `users.id` 时，也可调用子资源（用户由路径解析，请求体无需再传 `user_id`）：

```
POST /admin/users/:id/keys
```

请求体仅支持：`name`、`metadata`（对象或 JSON 字符串）、`reason`（可选）。响应信封与 `POST /admin/keys` 相同（`data.key`、`data.key_id` 等）。

---

## 更新 API Key（名称 / 状态 / metadata / 限流）

**不支持**在 `PATCH /admin/keys/:id` 上修改预算、`user_email` 等用户级字段；若传入 `budget_max`、`budget_base`、`budget_spent`、`budget_period`、`reset_budget`、`budget_reset_at`、`user_email` 等，服务端返回 **400**（提示改用 **`PATCH /admin/users/:id`**）。

### 请求

```
PATCH /admin/keys/:id
```

### 路径参数

| 参数 | 描述 |
|------|------|
| `id` | API Key ID (UUID) 或完整的 API Key (`sk-…`) |

### 请求体

至少提供以下字段之一：

```json
{
  "name": "new-label",
  "status": "revoked",
  "metadata": { "plan": "pro" },
  "metadata_replace": "{\"plan\":\"pro\"}",
  "rate_limit": { "rpm": 60 },
  "reason": "Admin update"
}
```

| 字段 | 说明 |
|------|------|
| `name` | 可选；字符串或 `null` 清空显示名 |
| `status` | 可选；如 `active`、`revoked` |
| `metadata` | 可选；**对象**时与现有 key `metadata` **合并**；**字符串**时视为整段替换（与 `metadata_replace` 语义相同） |
| `metadata_replace` | 可选；JSON 字符串，整段替换 metadata；勿与对象形式的 `metadata` 同时使用 |
| `rate_limit` | 可选；JSON 对象。`null` 表示该 Key 不限。当前仅支持 `rpm`（非负整数，该 Key 从当前时刻回溯 60 秒的滚动窗口内允许的请求数；`0` 拒绝所有计次请求）。与用户层 `users.rate_limit` **双重执行**（两层都是回溯 60 秒，各自独立计数），两者都要通过；超限仍返回同一 `429` + `gateway.rate_limited`（不区分哪一层）。`GET /v1/me` 与 `GET /v1/models` 两层都不计入。计数在代理服务进程内存中（多 isolate / 多副本为软上限）。省略则不改 |
| `reason` | 可选；写入用户审计等文案，缺省由服务端默认 |

### 响应

`data` 为更新后的密钥关联信息摘要（含从用户 JOIN 的只读预算字段，以及 `last_used_at` / `rate_limit`），字段与实现 `updateAdminKey` 返回一致。

### 示例

```bash
curl -X PATCH http://localhost:8789/api/admin/keys/uuid-here \
  -H "Authorization: Bearer sk-admin-xxx" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "rotated-label",
    "status": "active",
    "reason": "gwui:reactivate"
  }'
```

---

## 获取 Key 详情

根据 Key ID 或 Key 本身获取详细信息。

### 请求

```
GET /admin/keys/:id
```

### 路径参数

| 参数 | 描述 |
|------|------|
| `id` | API Key ID (UUID) 或完整的 API Key (sk-xxx 格式) |

### 响应

```json
{
  "success": true,
  "data": {
    "id": "uuid",
    "key": "sk-xxx...",
    "user_id": "string",
    "user_email": "user@example.com",
    "budget_max": 100.00,
    "budget_base": 100.00,
    "budget_spent": 15.50,
    "budget_period": "monthly",
    "budget_reset_at": "2024-02-01T00:00:00.000Z",
    "status": "active",
    "last_used_at": "2026-09-05T04:12:00.000Z",
    "rate_limit": { "rpm": 60 },
    "created_at": "2024-01-15T10:30:00.000Z",
    "updated_at": "2024-01-20T14:22:00.000Z",
    "spend": 15.50,
    "max_budget": 100.00
  }
}
```

> 注：`spend` 和 `max_budget` 字段用于兼容 LiteLLM 格式；`metadata` 在 `data` 内为解析后的对象（非法 JSON 时可能为 `null` / 省略）。`rate_limit` 为该 Key 的限流 JSON（`null` 表示该 Key 不限）；`last_used_at` 为最近一次写入请求日志的时间。

### 示例

```bash
curl http://localhost:8789/api/admin/keys/uuid-here \
  -H "Authorization: Bearer sk-admin-xxx"
```

---

## 删除 Key

从数据库物理删除该 **`api_keys`** 行。`user_audit_logs.api_key_id` 外键为 **`ON DELETE SET NULL`**（审计行保留，密钥引用清空）。`api_key_request_logs` 仍可能保留 `api_key_id` 引用（无 FK 或 `SET NULL`，依迁移）。吊销请优先使用 `PATCH` 将 `status` 设为 `revoked`。

### 请求

```
DELETE /admin/keys/:id
```

### 路径参数

| 参数 | 描述 |
|------|------|
| `id` | API Key ID (UUID) 或完整的 API Key (sk-xxx 格式) |

### 响应

成功：
```json
{
  "success": true,
  "message": "Key deleted successfully"
}
```

失败（Key 不存在）：
```json
{
  "success": false,
  "message": "Key not found"
}
```

### 示例

```bash
curl -X DELETE http://localhost:8789/api/admin/keys/uuid-here \
  -H "Authorization: Bearer sk-admin-xxx"
```

---

## 获取 Key 请求日志

获取指定 Key 的请求日志，支持分页和状态过滤。

### 请求

```
GET /admin/keys/:id/logs?page=1&page_size=20&exclude_status=incomplete
```

### 路径参数

| 参数 | 描述 |
|------|------|
| `id` | API Key ID (UUID) 或完整的 API Key (sk-xxx 格式) |

### 查询参数

| 参数 | 类型 | 默认值 | 描述 |
|------|------|--------|------|
| `page` | integer | 1 | 页码，从 1 开始 |
| `page_size` | integer | 20 | 每页数量，最大 100 |
| `exclude_status` | string | - | 排除指定状态的日志（如 `incomplete`） |

### 响应

日志行结构与 D1 `api_key_request_logs` 一致（节选常用字段）；`data` 为当前页的日志数组。

```json
{
  "success": true,
  "data": [
    {
      "id": "uuid",
      "api_key_id": "key-uuid",
      "user_email": "user@example.com",
      "model_id": "glm-4",
      "provider_id": "zhipu",
      "request_protocol": "openai",
      "upstream_protocol": "openai",
      "input_tokens": 150,
      "output_tokens": 320,
      "cache_read_tokens": 0,
      "cache_write_tokens": 0,
      "reasoning_tokens": 0,
      "total_tokens": 470,
      "metered_cost": 0.0045,
      "standard_cost": 0.0045,
      "charged_cost": 0.0045,
      "route_group": "default",
      "status": "success",
      "latency_ms": 1250,
      "error_message": null,
      "raw_usage": "{\"prompt_tokens\":150,\"completion_tokens\":320}",
      "created_at": "2024-01-20T14:22:00.000Z"
    }
  ],
  "total": 156,
  "page": 1,
  "page_size": 20
}
```

> 注：LLM、Audio token 与 Image token 模式按 `models.pricing_profile.tiers` 选档；Image `per_image`、Audio `per_second` 与 Agent Tool `fixed_tool_cost` 使用各自计费基数。模型请求中，`standard_cost` = 阶梯目录价 × 模型官方时段倍率（官方当刻价，不乘路由倍率，也不乘 `provider_factor`）；`metered_cost` / 路由侧 `charged_cost` = 官方当刻价 × 有效期内的 `provider_factor` × 该侧路由有效倍率（无 `schedule.mode` 时叠乘；`override` 时窗内用窗口 factor；有效期外供应商倍率为 `1`）；若 `users.charged_cost_factors` 命中该目录模型与本次 route group（具体分组，其次 `"*"`，数字覆盖全部分组），再按 `system_config.USER_CHARGED_COST_FACTOR_MODE`（默认 `multiply` 叠乘，`min` 取较小倍率）合成最终用户费用并六位四舍五入（只改最终 `charged_cost` 与预算累加）。**REST Tools** 在 catalog 的 `pricing` 中配置标准价与用户、供应倍率，收费 / 成本分别为标准价乘对应倍率（兼容旧独立单价，无 Route factor/schedule，也不应用模型专用用户倍率或模型官方时段），成功后分别写入三列，仅 `charged_cost` 累加预算。 **MCP Tools** 的 v2 配置保存标准价与用户、供应倍率，收费和成本分别为标准价乘对应倍率，v1 独立单价仍兼容；不应用模型专用用户倍率。嵌套 `metered`/`charged` tiers **不计价**。**`pricing_audit`** 新写入为 **v6**（模型见 `packages/core/src/db/pricing-audit.ts`；Tools 仍为 `kind=fixed_tool_cost` + `unit_prices` / `totals`；v4 / v5 历史行仍可解析，v6 模型审计可带 `provider_factor`、`catalog_schedule`、`user_charged_factor`、`user_charged_factor_route_group`、`user_charged_factor_mode` 与 `combined_charged_factor`，用户未命中时 factor 为 `null`）。**`request_protocol`** 为客户端调用的 Gateway 入口协议；**`upstream_protocol`** 为本次请求所选路由的 `model_routes.upstream_protocol` 快照。历史字段 `total_cost` 与 **`billing_factor`** 列已移除。列表接口返回列为 `api_key_request_logs` 全字段（与 `packages/core/src/types.ts` 中 `RequestLogRow` 一致）。

### 示例

```bash
curl "http://localhost:8789/api/admin/keys/uuid-here/logs?page=1&page_size=10" \
  -H "Authorization: Bearer sk-admin-xxx"
```

面向用户的「有活跃路由的模型」列表：**Agent / SDK** 用 **`GET /v1/models`**（用户 Key）；**门户 / 公开 discovery** 用 Proxy **`GET /catalog/models`**（无需 Key，含协议能力，见 [用户接口](./user.md#公开模型目录catalog-discovery)）。

**管理端基础数据**（Console Session 或具有对应权限的 `Authorization: Bearer <ADMIN_API_KEY>`，响应多为 `{ success, data, count? }`）：**`/admin/keys`**（上文用户 Key）与下列 Catalog API。

### Providers（`/admin/providers`）

一个 Provider = **一把** `api_key` + **`status`**（`active` \| `disabled`）+ **`kind`**。**无** `/admin/providers/:id/keys*` 子资源（迁移 0015 已删除 `provider_api_keys`）。

`name` 是账号别名。`kind` 取导入模板的稳定英文 `name`（如 `OpenCode Zen`），或显式自定义 `__custom__`。已有行默认 `''`，表示尚未分类。唯一约束是 `(name, kind)`：同一别名可以属于不同类型；同一类型下同名返回 **409**，正文为 `A provider with this name and type already exists`。列表与详情会附带运行时解析的 `kind_labels`、`kind_descriptions`（中、英、日、韩介绍，无模板时为 `null`）、`vendor_key`、`icon_key`、`catalog_links`（均不落库）；`GET /admin/providers` 顶层还会附带全量目录的 `kind_labels_by_kind` 映射（`kind -> { en, zh, ja, ko }`），供管理后台为存活供应商和已删除供应商的日志快照解析本地化类型名称。`note` 是运营手写备注。已设置 `kind` 时图标、介绍与链接只跟模板走；`__custom__` 使用通用图标且没有官方介绍；空 `kind` 仍按名称与 Endpoint 推断图标，介绍为 `null`。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/admin/providers` | 列表；`api_key` **脱敏**；每项含 `kind`、`kind_labels`、`endpoints`、`custom_params`、`status`、`has_pending_key`、`quota_supported`、`routes_count`、`active_routes_count`，顶层含 `kind_labels_by_kind` |
| POST | `/admin/providers` | 创建；**`name` + `api_key` + `kind` 必填**；`kind` 须为已知模板英文名或 `__custom__`；管理后台不提交 `id`，由服务端生成 UUID。API 仍可传可选 `id`。另可传 `note`、`endpoints`、`custom_params`、`status` |
| GET | `/admin/providers/:id` | 详情（脱敏 `api_key`） |
| PATCH | `/admin/providers/:id` | 部分更新；省略 `kind` = 不改类型；`kind: ""` = 标为尚未分类；省略 `api_key` = **不改密钥**；显式 `api_key: ""`（或 `null`）= **清空密钥**；`status` 仅 `active` \| `disabled`。改 `kind` 不覆盖已有 `endpoints`；省略 `custom_params` = 不改，显式 `null` = 清空 |
| DELETE | `/admin/providers/:id` | 删除；仍被 `model_routes` 引用时返回 **409**，须先删除或改绑对应 Target |
| GET | `/admin/providers/:id/api-key` | **揭示明文** `api_key`（`{ success, data: { api_key } }`） |
| GET | `/admin/providers/:id/quota` | 用该账号现有 `api_key` 实时查询额度。权限是 `providers.read`，响应不含密钥。不支持的 `kind`、空密钥或导入占位密钥返回 **400**。上游非 2xx 或响应无法解析返回 **502**（`message` 只有状态码，没有响应体）。超时返回 **504** |
| GET / POST | `/admin/providers/sync/diff`、`/sync/apply` | 与官方模板同步：`diff` 只读，只比对端点；`note` 不参与。差异只在管理员手动检查时计算，列表接口不带 |
| GET / POST | `/admin/providers/import/catalog`、`/import` | 静态模板导入（占位 key，须手动替换）。写入 `kind =` 模板英文名；`name` 按 `locale`（`zh` 中文，`ja` 日文，`ko` 韩文，其余英文）；介绍不入库。仅同一 `kind` 下同名才追加 `(2)` 后缀 |

**`custom_params`（Provider 级默认参数下界）**：JSON 对象，按**上游协议**分组，形如 `{ "openai": { "headers": {...}, "body": {...} }, "gemini": { "body": {...} } }`；协议 key 须为已支持的上游协议（`openai` / `anthropic` / `gemini` / `dashscope` / `minimax` / `volcengine` / `elevenlabs`），非法 key 返回 **400**。单个分组内的 `headers` / `body` 形状与 Route 级 `custom_params` 信封里的同名字段一致（受保护头不可配置，返回 **400**）；但 Provider 层**没有** `force_override`（该字段仍只属于 Route）。运行时该 Provider 下每条 Route 按自身 `upstream_protocol` 取出对应分组，与 Route 自己的 `custom_params` 合并为一份有效参数后再发往上游：headers 优先级为「协议默认头 < Provider < Route < 客户端（Route 未开 `force_override.headers` 时）」，body 优先级为「适配器默认 < Provider < Route < 客户端同名字段（Route 未开 `force_override.body` 时）」；**Route 打开 `force_override.body` 后，整份合并后的有效 body（含其中的 Provider 默认值）一起强制覆盖客户端**，不是只强制 Route 自己配置的字段。Provider 未配置该协议或该字段为空时行为与改造前完全一致。原生透传入口（DashScope / MiniMax / ElevenLabs / Volcengine 的直连路径）不合并 body 默认值（只替换 `model`），但仍会合并 headers。序列化后超过 32KB 返回 **400**。

`GET /admin/providers/:id/quota` 的 `data` 是归一化快照，不保存。请求发往与该 `kind` 默认域名同一注册域的 https origin；保存的 Endpoint 若换了注册域，则回退默认 origin。

```json
{
  "success": true,
  "data": {
    "adapter": "deepseek",
    "checkedAt": "2026-09-25T05:00:00.000Z",
    "state": "ok",
    "balances": [{ "currency": "CNY", "total": 9.99, "granted": 0, "paid": 9.99 }],
    "windows": []
  }
}
```

`state` 为 `ok`、`low`（任一窗口已用 ≥ 90%）、`exhausted`（返回的余额全部 ≤ 0、厂商标记不可用，或任一窗口已用 ≥ 100%）或 `unknown`。

| `kind` | 上游 | 映射 |
|--------|------|------|
| `DeepSeek` | `GET /user/balance` | 余额（含币种、赠送、充值） |
| `Moonshot AI` | `GET /v1/users/me/balance` | 可用余额、代金券、现金。`api.moonshot.cn` 为 CNY，`api.moonshot.ai` 为 USD |
| `SiliconFlow` | `GET /v1/user/info` | `totalBalance` / `balance` / `chargeBalance`，币种 CNY |
| `SiliconFlow (International)` | 同上，`api.siliconflow.com` | 同上，币种 USD |
| `OpenRouter` | `GET /api/v1/key` | Key 消费上限窗口 `key_limit`（USD）。未设上限时没有 `usedPercent` |
| `Novita AI` | `GET /openapi/v1/billing/balance/detail` | `availableBalance` / `cashBalance`，单位是 1/10000 USD |
| `DeepInfra` | `GET /payment/checklist` | 负的 `stripe_balance` 转为可消费 USD；正的 `limit` 与 `recent` 组成消费上限窗口。`suspended: true` 视为已用尽 |
| `StepFun` | `GET /v1/accounts` | `balance` 为可用余额（CNY）。累计充值与累计赠送不写入快照 |
| `Vercel AI Gateway` | `GET /v1/credits` | `balance` 为剩余额度（USD） |
| `OpenCode Go` | `GET /zen/go/v1/usage` | `rolling` / `weekly` / `monthly` 的已用百分比与重置时间。`rolling` 记为 `5h`。`status: rate-limited` 视为该窗口已用尽 |
| `Command Code` | `GET /alpha/billing/credits`；成功后再读 `GET /alpha/billing/subscriptions`，需要推算每月上限时再读 `GET /alpha/usage/summary` | 与 Provider API 同一把 Key。`monthlyCredits`、`purchasedCredits`、`freeCredits` 相加为剩余美元；有 `remainingCredits` 时以它为准。`windowLimits` 的 `fiveHour` / `weekly` 记为 `5h` / `weekly`（`used` / `cap` 为美元）。每月窗口优先用 `credits.monthlyCreditsGranted` 作上限，已用为上限减去 `monthlyCredits`。没有该字段、且已有滚动窗口时，用本账期 `totalMonthlyCredits` 加上剩余月度额度作为上限。重置时间取订阅 `currentPeriodEnd`。后两个请求失败或超时不影响已读到的余额和滚动窗口。按量计费且没有滚动窗口时，不编造每月窗口 |
| `ElevenLabs` | `GET /v1/user/subscription` | 请求头是 `xi-api-key`。响应字段仍是 `character_count` / `character_limit`，产品已改称 credits，数值不变，记为窗口 `credits`。`next_character_count_reset_unix` 为重置时间。`status: free_disabled` 视为已用尽。欧盟等驻留域名与默认 `api.elevenlabs.io` 同一注册域时，请求发往已保存的端点主机 |
| `MiniMax` | `GET https://www.minimaxi.com/v1/token_plan/remains`，失败时再请求 `GET https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains` | 优先取 `general` 模型的 5 小时与每周窗口。`*_usage_count` 是剩余次数；次数为 0 时改用剩余百分比。两台主机都在 `minimaxi.com` 上 |
| `Zhipu GLM (Coding Plan)` | `GET /api/monitor/usage/quota/limit` | `CREDIT_LIMIT` / `TOKENS_LIMIT`。`unit=3,number=5` 为 5 小时，`unit=6,number=1` 为每周。`usage` 是上限，`percentage` 是已用百分比 |
| `Z.AI GLM (Coding Plan)` | 同上，`api.z.ai` | 同上 |

`Kimi Code (Coding API)` 的额度接口没有稳定公开契约，当前 `quota_supported` 为 false。ZenMux、xAI、OpenAI、Anthropic 以及火山、百炼、腾讯的余额查询需要另一把管理密钥或 AK/SK，也不在这一接口里。

`endpoints` JSON 权威形状：

```json
{
  "openai": {
    "base": "https://api.example.com/v1",
    "endpoints": {
      "chat": "https://api.example.com/v1/chat/completions",
      "responses": "https://api.example.com/v1/responses",
      "images.generations": "https://api.example.com/v1/images/generations",
      "images.edits": "https://api.example.com/v1/images/edits",
      "audio.transcriptions": "https://api.example.com/v1/audio/transcriptions",
      "embeddings": "https://api.example.com/v1/embeddings"
    }
  },
  "anthropic": {
    "base": "https://api.example.com/v1",
    "endpoints": { "messages": "https://api.example.com/v1/messages" }
  },
  "gemini": {
    "base": "https://generativelanguage.googleapis.com/v1beta/models",
    "auth": "query-key",
    "endpoints": {
      "models.generate": "https://example.com/v1beta/models/{model}:{action}",
      "models.embed": "https://example.com/v1beta/models/{model}:{action}"
    }
  }
}
```

`base` 走标准路径派生；capability 完整 URL 模板存在则覆盖派生结果。Gemini canonical 键为 **`models.generate`**（向量模型另有 **`models.embed`**，用于 `:embedContent` / `:batchEmbedContents`），模板必须含 `{model}` 与 `{action}`；历史 `generateContent` / `streamGenerateContent` 键仍可读写，但新 UI 与规范化后的路由只生成 `models.generate`。可选 **`gemini.auth`**：`query-key`（`?key=`）或 `bearer`（`Authorization`）；省略则为 `query-key`。`auth` 仅允许出现在 `gemini`。

### Models / Routes

- **`/admin/models`**：CRUD；`PATCH` 可写 **`route_policy`**（TEXT JSON 或 `null` 清空）和运营备注 **`note`**。列表与详情另附 **`catalog_i18n`**（按 `models.id` 从模型目录解析的中、英、日、韩介绍，不落库；目录没有该模型或目录暂不可用时为 `null`）。含 **`GET /admin/models/import/catalog`** 与 **`POST /admin/models/import`**。Image 路由使用 OpenAI 协议；Audio 路由支持 OpenAI 与 DashScope，按 operation / adapter 校验。
- **`/admin/routes`**：REST `GET/POST`、`GET/PATCH/DELETE /:id`；列表支持 `?model_id=&provider_id=`。创建时校验 provider 对该协议是否配置了 `endpoints` base 或任一 capability，并创建或复用对应 Request Surface / Route Pool。
  - **`priority`**：层（Proxy 按 **DESC** 硬序）。
  - **`weight`**：同层权重，整数 **≥ 1**（默认 1）；非法 → **400**。
  - **`POST`** 省略或空白 **`route_group`** → **`default`**；**`PATCH`** 若含 `route_group` 则不得为仅空白（否则 **400**）。
  - **`request_protocol` / `request_operation`**：公开请求入口，例如 `openai` + `chat` / `responses`；省略 operation 使用兼容值 `*`。
  - **`upstream_protocol` / `upstream_operation`**：Target 实际调用的协议 / capability；省略 operation 时跟随请求 operation。
  - **`adapter`**：同协议、同 operation 使用 `passthrough`；OpenAI Images / ASR / TTS 转 DashScope 使用注册表中的显式 adapter。未声明的跨协议或 operation 组合返回 **400**，见[适配器与驱动](../architecture/adapters-and-drivers.md)、[DashScope 生图](../architecture/dashscope-image.md)与[DashScope 音频](../architecture/dashscope-audio.md)。
  - **`custom_params`**：JSON 对象，落库为信封 `{ headers, body, force_override }`。`headers`（字符串键值）注入上游 HTTP 头、**不**进入请求体；`body` 为请求体默认值；`force_override.headers` / `force_override.body` 仅在为 true 时写入，分别决定该侧是否路由覆盖客户端。`Authorization` / `Content-Type` / hop-by-hop 等受保护头不可配置（**400**）。仍接受旧扁平对象（顶层除 `headers` 外即请求体，两侧强制覆盖视为关），保存时规范成信封。语义见用户 API [Route 默认参数合并](user.md#route-默认参数合并)。
  - **`GET` 响应**：除 Target 字段外包含 `route_pool_id` 与 `surfaces`（JSON 数组字符串），用于还原 Surface → Pool → Target 拓扑。
- **`GET /admin/routes/options`**：返回路由编辑弹窗所需的 `models`、`providers` 与 `globalRouteStrategy`（需 `routes.read`）。其中每个供应商附带已配置的协议能力 `capabilities`，并按 `providers.kind` 从官网 `/api/catalog/provider-models`（经 `catalog-loader` 内存缓存）匹配并可选附带 `catalog_models` 上游模型候选列表；官网目录暂不可用或未收录该类型时省略 `catalog_models`，前端保持纯手工输入，不阻塞路由编辑。
- **`PATCH /admin/routes/pools/:poolId`**：设置当前 Pool 的策略与按层覆盖。body 示例：

```json
{
  "strategy": "hash_affinity",
  "tier_strategies": { "10": "hash_affinity", "0": "weight_priority" },
  "sticky_routing": { "enabled": true, "idle_ttl_seconds": 3600 }
}
```

  - **`strategy`**：四策略之一；`null` / 空值表示继承模型 / 全局配置。
  - **`tier_strategies`**：priority（整数键）→ 策略名；`null` / `{}` 清空列。非法 key 或策略名 → **400**。
  - **`sticky_routing`**：`{ enabled: boolean, idle_ttl_seconds?: number }`；`idle_ttl_seconds` 默认 3600，范围 60–86400；写入时递增 `sticky_epoch` 使旧绑定失效。
  - 字段均可选，至少提供其一。

- **Sticky 绑定可观测 / 排障**（挂在 `/admin/routes/pools/:poolId/sticky/*`，须在 `/:id` 通配之前注册）：
  - **`GET .../sticky/bindings/summary`** → `{ total_active, stale_count, targets: [{ route_target_id, active_count, share, last_updated_at }] }`。活跃行条件：`pool_epoch = route_pools.sticky_epoch` 且 `expires_at > now`。
  - **`GET .../sticky/bindings?page=&page_size=&route_target_id=`** → `{ items: [{ affinity_hash, user_id, email, model_id, route_group, protocol, route_target_id, expires_at, remaining_seconds, updated_at }], total, page, page_size }`。按 `updated_at` 倒序；`page_size` 默认 20，上限 100。用户信息来自绑定行的 `affinity_key`（迁移 0034）；该迁移前写入、尚未续期的行 `user_id` / `model_id` 等为 `null`。
  - **`GET .../sticky/bindings/lookup?user_id=&email=&model_id=&route_group=&protocol=&request_operation=`**  
    用 surface 上下文（`resolveModelSurface`）校验属于该 pool，再按 `SHA-256(userId|model|routeGroup|protocol)` 查绑定。`email` 与 `user_id` 二选一。返回 `{ user_id, affinity_hash, affinity_key, binding }`；`binding` 可为 `null`。
  - **`DELETE .../sticky/bindings/:affinityHash`**：强制删除该 hash 行（管理端解绑，无 token CAS）。
  - **`POST .../sticky/reset`**：仅 bump `sticky_epoch`，返回 `{ sticky_epoch }`。历史行不立即删除，随 GC / 覆盖消失。

完整拓扑与 operation 白名单见 [route-topology.md](../architecture/route-topology.md)。

### `models.route_policy`（`PATCH /admin/models/:id`）

模型级路由策略覆盖（优先级低于 Route Pool 与 `tier_strategies`，高于全局 `ROUTE_STRATEGY`）。形状与解析见 [route-strategies.md](../reference/route-strategies.md)。

```json
{
  "strategy": "hash_affinity",
  "rules": {
    "openai:default": { "strategy": "hash_affinity" },
    "openai.chat:default": { "strategy": "weight_priority" }
  }
}
```

- **清空**：`null` 或空串 ⇒ 列 `NULL`（回退全局）。
- **校验**：`normalizeModelRoutePolicyInput`；须含顶层 `strategy` 和/或至少一条合法 `rules`。
- **运行时**：仅 Proxy failover 路径；Admin Playground **不走**策略排序。解析时先看 `route_pools.tier_strategies[priority]`，再看 `route_pools.strategy`，然后才是模型 `route_policy`。

### `GET /admin/models/sync/diff` 与 `POST /admin/models/sync/apply`

- **价格来源**：导入预览、导入和同步均优先使用 `BILLING_CURRENCY` 对应的目录价格分支。该分支省略或为 `null` 时，按 `USD_TO_CNY_RATE` 将另一币种的单价换算后使用。调整汇率后，重新检查模型更新即可查看差异，选中价格并应用后写入 `models.pricing_profile`。
- **用途**：当前配置的模型目录更新后，让已导入的 `models` 行与官方值对齐。差异只在管理员点「检查官方更新」时计算，`GET /admin/models` 列表不带差异信息。
- **比对范围**：按 `models.id` 与目录项一一对应，字段为 `display_name`、`vendor`、`context_window`、`max_tokens`、`released_at`、`input_modalities`、`output_modalities`、`pricing_profile`。介绍只在模型目录里，`note` 是运营备注，两者都不参与比对。目录未给出（null）的字段不报差异，不会建议清空；模态不看顺序；价格优先取 `BILLING_CURRENCY` 对应的 `usd` / `cny` 分支（缺失时按 `USD_TO_CNY_RATE` 换算并标记 `converted: true`），按叶子路径（如 `tiers[0].input_price`）展示新增 / 变更 / 仅本地有。响应顶层另含 `billing_currency` 与 `exchange_rate`。
- **默认选择**：普通字段默认「采用官方」；`pricing_profile` 直接影响计费，默认「保留当前」，需管理员核对后再选。「保留当前」不落库，下次检查仍会显示。
- **应用**：请求体 `{ "items": [{ "model_id": "...", "fields": ["pricing_profile"] }] }`。服务端重新计算差异，只处理确实存在差异的所选字段，经 `updateModelService` 写入（路由价格覆盖的时段对齐照常执行）。不写 `note`、`tags`、`metadata`、`route_policy`，不碰路由。响应 `{ updated, skipped, failed: [{ model_id, message }] }`，单个模型失败不影响其它。
- **权限**：与其它 Admin 路由相同，后台 Session，或具有 `models.read` / `models.write` 的 `Authorization: Bearer <ADMIN_API_KEY>`。

### `GET /admin/models/import/catalog`

- **行为**：返回当前模型目录中每条预设的摘要（`id`、`display_name`、`vendor`、`kind`、`context_window`、`max_tokens`、`description`、`i18n`、`tier_count`、`pricing_label`、`pricing_available`、`pricing_converted`、`pricing_preview`），供管理端勾选后再调用 **`POST /admin/models/import`**。`kind` 为 `llm` \| `image` \| `asr` \| `tts` \| `embedding`（与管理后台模型列表 Kind 一致，规则见 [模型类型](../reference/model-kinds.md)）；语音识别与语音合成已分开，用户接口 `GET /v1/models?kind=asr` / `kind=tts` 与之对齐（`kind=audio` 为两者的兼容别名）。英文描述与本地化摘要直接维护在对应的模型预设记录中。价格预览按当前 **`BILLING_CURRENCY`** 优先取 `usd` / `cny` 静态分支，缺失时按 **`USD_TO_CNY_RATE`**（默认 `7`）从另一币种换算并标记 `pricing_converted: true`（与导入写入同源）；响应另含顶层 **`billing_currency`** 与 **`exchange_rate`**。

### `POST /admin/models/import`

- **请求体**：`{ "ids": ["glm-5", "gpt-5.2", ...] }`（**`ids` 必填**；须为非空字符串数组；重复 id 会去重；顺序保留）。介绍留在模型目录，不写入 `note`。
- **行为**：仅处理 `ids` 中在模型目录存在的 id；根据当前 **`BILLING_CURRENCY`**（`USD` → `usd` 分支，`CNY` → `cny` 分支；库内为其他历史值时按 **`USD`** 分支取价）优先使用该币种的静态目录价，若目录缺少该币种则按 **`USD_TO_CNY_RATE`**（默认 `7`）从另一币种换算后**整段**写入 `models.pricing_profile`（含 `tiers` / 图音频单价，以及可选官方时段 `schedule`）；**已存在同 `id` 的不导入、不覆盖**，该 id 记入 **`skipped_existing`**；否则 **INSERT** 新建。标签由运营在导入后自行维护，导入**不**写入 `model_tags`。未知 id 或校验失败记入 **`failed`**，其余仍处理。
- **响应** `data`：`{ "billing_currency_used", "created", "updated"（恒为 0）, "skipped_existing": string[], "failed": [{ "id", "message" }] }`。

### 运维验收：文生图模型 `gpt-image-2`

> 模型与计费总览见 [文生图模型（Image Models）](../reference/image-models.md)。

不新增独立「Images」管理页；与 LLM 共用 Models + Routes。Admin 内闭环：**Routes → Playground → Simulator → Request Logs**。

1. **Provider**：配置可用的 OpenAI（或兼容）Provider Key，并在 `endpoints.openai` 写 `base`（如 `https://api.openai.com/v1`）或 `endpoints.images.generations` 完整 URL。
2. **Import**：Admin → Models → Import → 勾选 **`gpt-image-2`**（`output_modalities: ["image"]`，`pricing_profile.tiers` 含 `image_*` token 单价）。**已存在同 id 不会覆盖**——旧按张行需 **删除后 re-import** 或打开编辑填入 token 单价后保存。
3. **列表**：筛选 Kind=Image，卡片应显示 Image token 单价（如 text / img-in / img-out）。
4. **Routes**：为 `gpt-image-2` 建路由；弹窗 Billing「Standard (catalog)」应显示 **token 分项单价**；`upstream_protocol` 对 OpenAI 兼容生图锁定 `openai`，DashScope 转换允许 `dashscope`（保存 anthropic/gemini 应 400）。Models admin 本身不引用 provider base URL。
5. **Playground**（不计费、不写 logs）：选 openai 透传路由 → Send → 上游由 `resolveUpstreamEndpoint(…, images.generations)` 解析（通常 `…/images/generations`）返回图并可预览。DashScope 转换路由同样可测：请求体仍用 OpenAI Images JSON，调试台改写成 `images.generations.multimodal`。anthropic / gemini 路由禁用 Send。
6. **Simulator**（真实 Proxy）：选同一模型 → 协议锁定 openai → 请求打到 `{proxy}/v1/images/generations` → 出图；**Open Request Logs** 核对 `raw_usage` 与 `pricing_audit.kind=image_tokens`，`charged_cost` 随 usage 分项变化（非固定按张）。DashScope 转换路由也走这条 OpenAI 入口（adapter `dashscope-image-*`），不要改成 dashscope 协议。
7. **回归**：任意 LLM 模型仍走 chat/completions（Playground / Simulator 行为不变）。
8. **curl**（可选，用户 API Key）：

```bash
curl -sS "$GATEWAY_URL/v1/images/generations" \
  -H "Authorization: Bearer $USER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gpt-image-2","prompt":"a red apple","size":"1024x1024","quality":"low","n":1}'
```

成功响应含图片；请求日志按上游 `usage` token 分项扣费。用户 API 说明见 [user.md「Images」](user.md#images图片生成--编辑)。

### 运维验收：语音转写 `whisper-1` / `gpt-4o-*-transcribe`

不新增独立「Audio」管理页；与 LLM / Image 共用 Models + Routes。Admin 内闭环：**Routes → Playground → Simulator → Request Logs**。用户 API 见 [user.md「语音转写」](user.md#语音转写audio-transcriptions)。

1. **Provider**：配置可用的 OpenAI（或兼容）Provider Key；`endpoints.openai.base`（如 `https://api.openai.com/v1`）即可派生 `/audio/transcriptions`，或在 `endpoints.openai.endpoints["audio.transcriptions"]` 写完整 URL。
2. **Import**：Admin → Models → Import → Kind=Audio → 勾选例如 **`whisper-1`**（`per_second`）或 **`gpt-4o-mini-transcribe`**（`token`）。**已存在同 id 不会覆盖**——改价需删除后 re-import，或打开编辑后保存。
3. **列表**：筛选 Kind=Audio；卡片按模式展示按秒单价或 token in/out（$/1M）。
4. **Routes**：为模型建路由；`upstream_protocol` **锁定 openai**（保存 anthropic/gemini 应 400）；Billing「Standard (catalog)」应显示对应 Audio 目录价。
5. **Playground**（不计费、不写 logs）：选该 openai 路由 → 上传音频 → Send → 上游由 `resolveUpstreamEndpoint(…, audio.transcriptions)` 解析；非 openai 路由禁用 Send。
6. **Simulator**（真实 Proxy）：选同一模型 → 协议锁定 openai → 请求打到 `{proxy}/v1/audio/transcriptions` → 出转写文本；**Open Request Logs** 核对：
   - `whisper-1`：`billing_kind=audio_per_second`、`audio_duration_seconds`、`pricing_audit.kind=audio_per_second`
   - `gpt-4o-*-transcribe`：`billing_kind=audio_tokens`、`pricing_audit.kind=audio_tokens`（含 `tokens.*`）
7. **curl**（可选，用户 API Key）：

```bash
curl -sS "$GATEWAY_URL/v1/audio/transcriptions" \
  -H "Authorization: Bearer $USER_API_KEY" \
  -F model=whisper-1 \
  -F file=@recording.webm \
  -F language=zh \
  -F response_format=json
```

### 运维验收：国内文生图 `seedream-*`（火山方舟）

与 `gpt-image-2` 共用同一套 OpenAI Images 驱动；Seedream 目录价为 **`image_billing_mode: per_image`**（按张），不再用 16384 token 折算。

1. **Provider**：Admin → Providers → Import → **Volcengine Ark**（`openai` 只配 `endpoints.chat`，生图走 `volcengine.base`；**不要**写 `openai.base`，否则会派生出不存在的 `/images/edits`）。填入火山 API Key。
2. **Import**：Models → Import → 勾选：**`doubao-seedream-5-0`** / **`doubao-seedream-5-0-pro`**。**已存在同 id 不会覆盖**——改价需删后 re-import、PATCH，或跑 `node scripts/db/migrate-image-billing-modes.mjs --dry-run` / `--apply`。
3. **目录价口径**（**`per_image`**；权威单价 `image.default`；与火山方舟 / BytePlus 公开价对齐）：
   | catalog / `provider_model_name` | 官方约价 | `image.default` CNY | USD |
   |---|---|---|---|
   | `doubao-seedream-5-0` | ¥0.22 / 张（一口价，不按分辨率翻倍） | **0.22** | **0.035** |
   | `doubao-seedream-5-0-pro` | 单图生成 ≤261 万像素（1.5K 及以下）¥0.30 / 以上 ¥0.60；参考图首张免费、之后 ¥0.02 | `by_size`：`1k` / `1.5k` **0.30**，`2k` **0.60**；缺省 **0.60**（方舟默认 2K）；`image.input.default=0.02` | **0.045** / **0.09**；input **0.003** |
4. **Routes**：OpenAI SDK 入口选适配器 `volcengine-image`（上游 `volcengine` / `images.generations`）；流式与方舟原文走原生透传 `POST /volcengine/api/v3/images/generations`。`provider_model_name` 填方舟 Model ID。`watermark` 等由客户端请求或 route `custom_params` 按需传入，**不**写在模型预设里。
5. **Playground / Simulator**：选该路由 → generations；Seedream **图生图**走 `POST /v1/images/generations` + JSON `image`（勿用 multipart `/v1/images/edits`，火山无 OpenAI edits 形态）。
6. **Request Logs**：核对 `pricing_audit.kind=image_per_image`、`billing_kind`、`output_image_count=1`、`charged_cost≈官方单价×charged_factor`。
7. **curl**（用户 API Key）：

```bash
curl -sS "$GATEWAY_URL/v1/images/generations" \
  -H "Authorization: Bearer $USER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"doubao-seedream-5-0","prompt":"海边灯塔水彩封面","size":"2K","n":1,"watermark":false}'
```

### `pricing_profile` / `price_override` 契约（`/admin/models`、`/admin/routes`）

- **模型目录价**：`models.pricing_profile`（TEXT JSON）。
  - **Token（LLM）**：canonical `{ "tiers": [...] }`。非末档 `upto` 为有限数字 **≥ 0**；**末档 `upto` 为 JSON `null`**（开放上界）。LLM 选档 basis 为上游 **`input_tokens`**（`packages/core/src/db/pricing-profile.ts`）。
  - **Image 双模式**（显式 `image_billing_mode`；Admin 保存禁止混配）：
    - **`token`**：`{ "image_billing_mode": "token", "tiers": [ { image_* $/1M ... } ] }`。扣费权威 = 上游 `usage`；`pricing_audit.kind=image_tokens`。缺省无 mode 且 tier 含正 `image_*` 时运行时推断为 `token`。
    - **`per_image`**：`{ "image_billing_mode": "per_image", "image": { "default", "input"?, "uncertain_result_policy"? } }`（**无 `tiers`**；写入时会剥离历史占位零档）。扣费权威 = 确认输出张数 × `image.default`（+ 可选参考图 `image.input`）；`pricing_audit.kind=image_per_image`。日志列 `billing_kind` / `input_image_count` / `output_image_count`。
    - 无 mode 且仅有 legacy `image` 块：**不计费**（避免旧数据突然扣款）；须显式设 `per_image` 或跑迁移脚本。
    - GPT Image / Gemini：token 预设；Seedream / 千问 / 万相 / MiniMax / GLM / Grok：per_image 预设（见 [image-models.md](../reference/image-models.md)）。
  - **Audio 双模式**（显式 `audio_billing_mode`；Admin 保存禁止与 Image 计费字段混配）：
    - **`per_second`**：`{ "audio_billing_mode": "per_second", "audio": { "price_per_second", "minimum_seconds"? } }`（**无 `tiers`**）。扣费权威 = 计费秒数 × `price_per_second`；`pricing_audit.kind=audio_per_second`。日志列 `billing_kind=audio_per_second`、`audio_duration_seconds`。
    - **`token`**：`{ "audio_billing_mode": "token", "tiers": [ { "input_price", "output_price", "upto": null } ] }`（$/1M）。扣费权威 = 上游 transcription `usage`（`type=tokens`）；`pricing_audit.kind=audio_tokens`。日志列 `billing_kind=audio_tokens`，并写入 input/output token。
    - 预设：`whisper-1` → `per_second`；`gpt-4o-mini-transcribe` / `gpt-4o-transcribe` / `gpt-4o-transcribe-diarize` → `token`（见 [user.md「语音转写」](user.md#语音转写audio-transcriptions)）。
  - **官方分时时段（`schedule`，可选）**：与 `tiers` / `image` / `audio` 同级，写入已有 `pricing_profile` TEXT JSON，无独立迁移。元素复用路由侧窗口形状 `{ start, end, factor, days? }`，单一 `factor` 作用于该档全部单价（input / output / cache / image_* / audio_*）。命中窗口取 `factor`，未命中为 `1`（无需 `mode`）。时区沿用 `system_config.BUSINESS_TIMEZONE`，不写入 JSON。半开区间 `[start, end)`，仅 `end` 可为 `24:00`，`start` 不得为 `24:00`；`factor ≥ 0`；同侧窗口禁止重叠。非法 `schedule` 会使整个 `pricing_profile` 解析失败。未配置时行为与历史一致。
  - Request log：迁移 **`0013_request_log_image_billing`** 增加 `billing_kind`、`input_image_count`、`output_image_count`；**`0014_request_log_audio_billing`** 增加 `audio_duration_seconds`。
- **模型 Kind（Admin UI，无独立 DB 列）**：Kind 为 `llm` | `image` | `asr` | `tts` | `embedding`，由 `input_modalities` / `output_modalities` / `pricing_profile` 派生，判定顺序、模态签名与一致性校验见 [模型类型](../reference/model-kinds.md)（实现：`packages/core/src/db/model-kind.ts` 的 `resolveModelKind`）。要点：
  - **Embedding**：`output_modalities` 含 `embedding`。
  - **Image（文生图）**：`output_modalities` 含 `image`（**不要**用 `input` 含 `image` 判断——多模态 LLM 也会有）；仅当输出模态缺失时，才用历史 `pricing_profile.image` 兜底。
  - **ASR（语音识别）**：有效 `audio_billing_mode` 为 `per_second`（+ `audio`）或 `token`（+ `tiers`）；无有效计费模式时按模态签名（输出仅 `text`、输入含 `audio`）兜底。
  - **TTS（语音合成）**：有效 `audio_billing_mode` 为 `per_character`（+ `audio.price_per_character`）；无有效计费模式时按模态签名（输出仅 `audio`、输入仅 `text`）兜底。
  - **LLM**：其余（含输出同时有 `text` 与 `audio` 的全模态模型）。
  - **保存校验**：`POST` / `PATCH /admin/models` 在计费模式与模态互相矛盾时返回 400（如 `per_character` 但输出不含 `audio`），更新时与库里现有值合并后校验。
  - Models / Routes UI 侧栏 Kind 为 **`llm` | `image` | `asr` | `tts` | `embedding`（模型页另有 All）**，URL `?kind=` 与 `?vendor=` 组合；默认 `llm`，旧链接的 `?kind=audio` 落到 `asr`。Image 卡片按 mode 展示 `/M` 或 `/image`；ASR 卡片按 mode 展示 `/s` 或 token in/out；TTS 卡片展示按字符单价。
  - 文生图与语音转写**不使用**聊天字段 `context_window` / `max_tokens`（多数预设与保存为 `null`；Admin 卡片/表单隐藏这两项；部分 ASR token 预设可带 context/max 供上游约束）。LLM 的 `max_tokens` 缺省仍为 8192。迁移 **`0010_models_max_tokens_nullable`** 允许 `max_tokens` 为 NULL。
- **路由计价（canonical）**：`model_routes.price_override` 只维护倍率（不复制计费模式或基础单价），**不再**要求 nested `metered` / `charged` tiers：

```json
{
  "provider_factor": 0.5,
  "provider_factor_starts_at": "2026-10-01T00:00:00.000Z",
  "provider_factor_expires_at": "2026-11-01T00:00:00.000Z",
  "charged_factor": 1.2,
  "metered_factor": 1.0,
  "schedule": {
    "mode": "override",
    "provider": [
      { "start": "00:00", "end": "08:00", "factor": 0.4, "validity": { "starts_at": "2026-10-15T00:00:00.000Z", "expires_at": "2026-12-01T00:00:00.000Z" } }
    ],
    "charged": [
      { "start": "00:00", "end": "24:00", "factor": 1.2, "days": [1, 2, 3, 4, 5] },
      { "start": "00:00", "end": "24:00", "factor": 0.8, "days": [6, 7] }
    ],
    "metered": [
      { "start": "00:00", "end": "24:00", "factor": 1.2, "days": [1, 2, 3, 4, 5] },
      { "start": "00:00", "end": "24:00", "factor": 0.8, "days": [6, 7] }
    ]
  }
}
```

  - `provider_factor`：供应商倍率（缺省 `1`，`≥ 0`）。可选 `provider_factor_starts_at` / `provider_factor_expires_at`（UTC ISO；Admin 按 `BUSINESS_TIMEZONE` 编辑）是默认有效期。`starts_at` 含、`expires_at` 不含；两端都可省略。未命中供应商时段，或 `schedule.provider` 窗口省略 `validity` 时，沿用这组默认有效期。不在有效期内，或任一端无法解析时，供应商倍率为 `1`。过期配置留在 JSON 里，不自动删除。计费时刻仍是请求开始时间。v2.12.0 及更早版本中，同名字段只是 `metered_factor` 缺失时的回退值，2.13.0 起改为供应商倍率，两者语义不同。
  - `charged_factor` / `metered_factor`：相对**官方当刻价**（阶梯目录价 × 模型 `pricing_profile.schedule` 命中倍率，未命中为 1）的默认倍率（缺省 `1`）；未命中路由分时时段时使用。有效期内再乘 `provider_factor` 的有效值。
  - `schedule`（可选）：分时窗口，时区为 `system_config.BUSINESS_TIMEZONE`；半开区间 `[start, end)`，仅 `end` 可为 `24:00`；允许跨午夜。可选 `days` 为 ISO 星期数组（`1`=周一 … `7`=周日）；省略表示每天。跨午夜时 `days` 锚定窗口**开始日**（例如周五 `22:00–06:00` 覆盖周五 22:00 至周六 06:00）。窗口在请求进入 Gateway 时锁定，长流式请求跨越边界不会切换倍率。同侧窗口在一周循环上禁止重叠。`schedule.provider` 与 charged / metered 共用 `schedule.mode`。
  - `schedule.provider[].validity`（可选）：`{ "starts_at"?: UTC ISO, "expires_at"?: UTC ISO }`，独立配置该时段供应商倍率的有效期。`{}` 表示不限制日期；省略整个字段则继承根级默认有效期。先按业务时区选中每日时段，再判定该行有效期。未开始或过期时供应商倍率按 `1`，不会回退到基础供应商倍率；该行用户计费与供应成本倍率继续生效。审计中的 `provider_factor.starts_at` / `expires_at` 记录实际选中行的日期。
  - **与模型官方时段严格一致**：模型 `pricing_profile.schedule` **为空**时，路由可自由配置时段。模型官方时段**非空**时，路由 `schedule.charged[]` 与 `schedule.metered[]` 的窗口集合必须**各自**与官方窗口逐一相同（`start` / `end` / `days`；空 `days` 与全 7 天等价）。`schedule.provider[]` 为空时放行；非空时也必须与官方窗口逐一相同。`POST`/`PATCH /admin/routes` 在校验 `price_override` 后按最终 `model_id` 检查。`PATCH /admin/models` 若官方窗口集合变化且新官方时段非空，会把该模型下**所有**（含未激活）且**已配置分时窗口**的路由 `schedule` 重置为同一套窗口（charged / metered 的 `factor` 恢复为 `1`；仅当原先已有 `schedule.provider` 时才写入 factor 为 `1` 的 provider 窗口），未配置时段的路由保持为空（运行时按 1）。管理后台在模型时段倍率区展示固定说明。
  - `schedule.mode`：
    - **缺省或 `"multiply"`**（存量）：用户侧有效倍率 = 有效期内的供应商倍率 × `charged_factor` × 命中窗 `factor`（未命中窗按 `1`；有效期外供应商倍率为 `1`）；`metered_cost` 同理。
    - **`"override"`**（Admin UI 新写入）：命中窗时窗口 `factor` 就是该侧对官方当刻价的倍率；未命中用上方默认倍率。三侧共享 `mode`，各写自己的窗口。有效期内再乘供应商倍率。
  - `standard_cost` = 官方当刻目录价（含模型时段，不含路由倍率，也不乘 `provider_factor`）。`charged_cost` / `metered_cost` = 官方当刻价 × 对应侧有效倍率 × 有效期内的供应商倍率。嵌套 `metered`/`charged` tiers **写入时剥离、运行时忽略**。`pricing_audit` 新写入为 **v6**：`snapshot.standard.schedule` 记录目录时段；supplier / user_charge 的 `effective_factor` 已含供应商倍率，`provider_factor` 记录基础值、是否生效、起止时间和该侧分时。v5 历史行仍可解析。`evaluated_at_utc` 记录本次选窗使用的请求开始时刻，并带 `local_weekday`（1–7）。非法 `mode`、非法 `days`，或 `starts_at` 不早于 `expires_at`，在 Admin API 写入时拒绝。**历史日志不回补**：上线前写入的 `standard_cost` 仍是裸目录价。
- **公开列表**：`GET /v1/models` 与 `GET /catalog/models` 均返回解析后的 `pricing_profile` 对象（含 `schedule` 定义，若已配置）；`model_info.input_price` / `output_price` 为 **兼容展示**：取各档中 **最低 `input_price`** 所在档的 in/out，**不含**官方时段。外部自行计算当刻价时须另行约定 `BUSINESS_TIMEZONE`。详见 [user.md「获取模型列表」](user.md)。

#### Gateway Admin UI — Model Routes「Billing & Cost」

与 Proxy `usage-tracker` 一致：

| 区块 | 含义 | 数据来源 |
|------|------|----------|
| **Standard price** | 官方当刻目录价（只读；含模型官方时段） | `models.pricing_profile`（LLM/Image token/Audio token 的 tiers，或 Image per_image / Audio per_second 的单价块，再乘 `schedule`） |
| **Provider factor** | 供应商倍率；可选起止时间。有效期内同时乘到用户倍率与成本倍率。标准价不乘。毛利率 `1 − M/C` 与该倍率无关 | `price_override.provider_factor` 及 `provider_factor_starts_at` / `provider_factor_expires_at` |
| **Charged factor** | 用户侧默认倍率（窗外） | `price_override.charged_factor` |
| **Metered factor** | 供应侧默认倍率（窗外） | `price_override.metered_factor` |
| **计费倍率** | 统一展示默认行与时段行。默认行显示“全部时段”或“其他时段”；每行可编辑三侧倍率及独立供应商有效期。模型已配官方时段时 start/end/days 只读 | `price_override.schedule`（`mode: "override"`） |

编辑旧配置时会将继承的供应商有效期显式保留到每行，之后调整默认行日期不影响其他时段；保存继续使用 `override` 模式。

路由列表卡片展示 **`Ch ×`** / **`M ×`**；配置了供应商倍率时附加 **`P ×`** 及生效中 / 未开始 / 已过期。有 schedule 时附加 **Sch** 提示。公开折扣按目录价 × 有效供应商倍率 × 用户倍率展示。

---

<a id="admindashboard"></a>

## 仪表盘与聚合（`/admin/stats`、`/admin/config`、…）

与 **`/admin/keys`** 相同，请求需使用浏览器会话，或携带具有对应权限的 **`Authorization: Bearer <ADMIN_API_KEY>`**。成功响应一般为 `{ "success": true, ... }`；无效或已吊销 Key 返回 401，权限不足返回 403（`code: "ADMIN_PERMISSION_DENIED"`）。

### `GET /admin/stats`

查询参数：

| 参数 | 说明 |
|------|------|
| `range` | `1h` / `1d` / `24h` / `7d` / `14d` / `30d`（UI 快捷按钮；`90d` 仍可通过 API 传入）；无 `start_date`+`end_date` 时默认 `1d` |
| `start_date` / `end_date` | UTC `YYYY-MM-DD HH:mm:ss`；**与 Request Logs / Analytics 相同**；两者同时提供时优先于 `range` |
| `preset` | 仪表盘对比提示。`today` 且起点等于业务日界时，与前一业务日的相同已过时长比较；其余值比较紧邻之前的等长时段，不影响请求时间窗解析 |

响应 `data` 含：

- **`gateway`**：活跃 Key 数、`keysTotal` / `keysActive`、`accountsTotal` / `accountsActive`、当日请求数/费用/Token/错误率
- **`kpi`**：时间窗内总请求、成功率、三档成本、`activeUsers`、错误率、Token 汇总（input/output/cache）、`avgLatencyMs`、近 60 秒近似 **`rpm`** / **`tpm`**
- **`modelDistribution`**：按 `model_id` 聚合 Top 10（请求、Token、三档成本）
- **`topUsers`**：按 `charged_cost` 排序 Top 12
- **`timeseries`**：按 `granularity`（仅 `range` 时 `1h`/`1d`/`24h`→`hour`，更长→`day`；显式起止时不超过 48 小时为 `hour`）的 Token/请求/成本趋势；含 `cache_hit_rate`。`bucket` 是 `BUSINESS_TIMEZONE` 墙钟（日：`YYYY-MM-DD`，小时：`YYYY-MM-DD HH:MM:SS`），不是 UTC
- **`granularity`**：`hour` | `day`
- **`recentLogs`**、**`recentErrors`**
- **`operations`**：区间运行摘要，基于全部匹配日志聚合，不使用近期活动样本。`window` 返回当前与对比窗口，均为半开区间；结束时间包含 API 所指定的秒，未来结束时间截到当前秒。`current` / `previous` 含请求状态计数、`charged` / `metered` / `standard` / `errorCost` 金额、故障转移请求数与有效记录数、平均上游尝试及样本数。成功请求计时使用原始样本的最近秩中位数与 P95：`ttftP50` / `ttftP95` 仅含有有效首响应计时的成功流式请求，优先首推理 Token，否则首正文 Token；`latencyP50` / `latencyP95` 是成功请求总耗时。两者都返回样本数，无样本为 `null`。`providers` 是按失败数排序的前 5 个上游账号，含总请求、失败及受影响的已识别用户数。`errorCategories` 按最终错误的 HTTP 状态及消息启发式归为限流、超时、鉴权、上游服务、请求参数或其他，不含没有写入请求日志的前置拒绝。

### 配置读写约定

| 接口 | 读取 / 写入权限 | 省略顶层 `value` 时的处理 |
| --- | --- | --- |
| `/admin/config` | `config.read` / `config.write` | 单键更新按空字符串交给该键的校验逻辑，可能清空、重置或被拒绝 |
| `/admin/rest-services` | `rest.read` / `rest.write` | 跳过这一项，保留数据库中的值 |

两个接口的 GET 响应都设置 `Cache-Control: no-store`。读取明文需要[对应模块的独立权限](../reference/admin-rbac-implementation.md#权限清单与依赖)。只有写权限时仍可提交新凭据。保存脱敏结果时请区分以下情况。

- 整个敏感值为 `••••••••` 时跳过该键。例如编辑其他配置时，原样回传 Webhook 掩码可保留已有地址。
- 在工具目录 JSON 中，保留供应商对象并省略凭据字段，或在原路径回传掩码，会复用原凭据。删除整个供应商对象不会保留该对象。
- 显式传入顶层 `value: null` 时，两个接口都按空字符串交给该键的校验逻辑。

### `GET /admin/config`

需要 `config.read`。返回 `{ success, data: [{ key, value, description }, ...] }`，排除旧版 `MASTER_KEY`。敏感系统配置按 `config.secrets.read` 判断是否返回明文。即使从此接口读取，REST 工具目录的凭据也按 `rest.secrets.read` 判断。

### `PUT /admin/config`

请求体：`{ "key": "string", "value": "string" }`（`key` 必填；`value` 可省略或 `null` 视为空字符串；`MAINTENANCE_MODE` 请改用专用 `/admin/maintenance` 接口，本接口拒绝写入）。完整配置键总表、热生效缓存（TTL）及并发边界见 [system-config.md](../reference/system-config.md)。

- **`BILLING_CURRENCY`**：仅允许写入 **`USD`** 或 **`CNY`**（大写）；否则返回 `400` 与 `success: false`。
- **`USD_TO_CNY_RATE`** 表示 1 美元折合的人民币金额，默认值为 `7`。允许大于 `0` 且小于 `100` 的有限数值，其他值返回 `400`。也可在系统配置（System config）的「美元兑人民币汇率（USD to CNY Exchange Rate）」中设置。
- **`ROUTE_STRATEGY`**：仅允许 **`hash_affinity`** \| **`weighted_random`** \| **`weight_priority`** \| **`weighted_round_robin`**（小写）；非法 → `400`。这是全局同层路由策略缺省，模型 `route_policy` 与 `route_pools.strategy` 可覆盖。详见 [route-strategies.md](../reference/route-strategies.md)。Proxy 进程内缓存约 **30s**。
- **`USER_CHARGED_COST_FACTOR_MODE`**：仅允许 **`multiply`** \| **`min`**（小写）；非法 → `400`。控制 `users.charged_cost_factors` 如何与路由 Charged 有效倍率合成最终用户费用：默认 **`multiply`** 为路由用户计费 × 用户倍率；**`min`** 取两者较小值。用户倍率按本次 route group 查找（具体分组，其次 `"*"`，数字覆盖全部分组）。该模型与分组都未配置时两种模式都保持路由价。Proxy 进程内缓存约 **30s**。
- **`CIRCUIT_BREAKER_POLICY`**：JSON 字符串（空串 / `{}` 可重置回默认），统一热配置 11 类异常的 Failover 开关与 `max_switches`、`provider` 上游熔断与 `user_model` 用户+模型熔断及内存态清空时间戳 `reset_epoch`。Proxy **30s** 缓存热生效；字段语义见 [error-handling-matrix.md](../architecture/error-handling-matrix.md)。
- **`ALERT_WEBHOOK_POLICY`**：JSON 字符串（空串 / `{}` 可重置回默认），控制错误 Webhook 总开关、各错误码开关与 `P1/P2/P3` 级别以及 `dedup_window_seconds`（默认 `60s`）同类告警静默去重窗口。Proxy **30s** 缓存热生效。
- **`CLIENT_ABORT_POLICY`**：文本流客户端取消策略，独立保存，30 秒内生效。示例 `{"before_first_event":"drain","drain_timeout_ms":90000}`。`before_first_event` 可选 `drain`（默认）或 `cancel`，行为见[客户端取消与计费](../reference/streaming-billing.md#客户端取消与计费)。`drain_timeout_ms` 取 1000 至 600000 的整千毫秒，默认 90000。空字符串恢复默认值。未知字段及非法值返回 400。
- **`UPSTREAM_TIMEOUT_POLICY`**：JSON 字符串，统一热配置 LLM 流式（`stream_headers_timeout_ms`、`stream_first_chunk_timeout_ms`、`stream_idle_timeout_ms`）与多模态/非 LLM（`image_timeout_ms`、`asr_timeout_ms`、`tts_timeout_ms`、`embedding_timeout_ms`）超时（毫秒；数值范围 `1000..1800000`）。其中有备用候选时，首包等待上限 `stream_first_chunk_timeout_ms` 也直接作为首个真 SSE 事件预读故障转移阈值（超时 524 切换并重新计时）。写入后 Proxy 30s 缓存热生效，优先于环境变量。详见 [streaming-billing.md](../reference/streaming-billing.md)。

> 底层账务兜底 `USAGE_SAFETY_TIMEOUT_MS`（默认 10 分钟）仅支持代理服务代码默认 / 环境变量覆盖，不在本接口开放；这 7 项超时仍保留对应 `*_TIMEOUT_MS` 环境变量作为未配置 `UPSTREAM_TIMEOUT_POLICY` 时的兜底。见 [streaming-billing.md](../reference/streaming-billing.md)。

### `GET /admin/rest-services` 与 `PUT /admin/rest-services`

工具配置页通过此接口读写下表中的目录与启用项。GET 返回格式与 `GET /admin/config` 相同，仅包含下表中的键。PUT 接受单个 `{ key, value }` 或 `{ changes: [{ key, value }, ...] }`，目录的 `value` 是 JSON 字符串。

批量保存先按本次提交的目录和启用项联合校验，二者提交顺序不限。重复键、非工具配置键或启用项缺少有效凭据时返回 400，整批不写入。系统配置接口仍支持单键更新。需要同时切换供应商和移除旧凭据时，使用批量接口。

| 工具 | Catalog 键 | Active 键 | Provider 白名单 |
|------|------------|-----------|-----------------|
| Web Search | `WEB_SEARCH_CATALOG` | `WEB_SEARCH_ACTIVE` | `bocha`、`tavily`、`cleversee`、`tencent_wsa`、`deepseek` |
| Web Fetch | `WEB_FETCH_CATALOG` | `WEB_FETCH_ACTIVE` | `firecrawl`、`tavily`、`jina`、`deepseek` |
| Web Deep Search | `WEB_DEEP_SEARCH_CATALOG` | `WEB_DEEP_SEARCH_ACTIVE` | `firecrawl`、`jina`、`deepseek` |
| AI Detection | `AI_DETECTION_CATALOG` | `AI_DETECTION_ACTIVE` | 当前 `tencent_tms`（多 provider 架构，可扩展） |

Catalog JSON 以 Provider id 为键。新价格使用版本化 `pricing`，例如：

```json
{
  "bocha": {
    "apiKey": "your-provider-key",
    "pricing": { "v": 2, "standard": 0.01, "chargedFactor": 1.2, "meteredFactor": 0.8 }
  }
}
```

标准价与倍率均须为非负有限数字，两个倍率省略时为 1；标准价先舍入到六位小数，再计算收费和成本并分别舍入到六位小数，倍率保留精度。REST 与 MCP 共用 `resolveToolFactorPrices` 和价格编辑器。用户倍率为 0 时用户免费，仍记录供应成本。三个联网工具成功时计 1 request；AI Detection 的凭证字段并集 + `pricing` + 可选 `billingUnitChars` 保持原字符计费：按输入字符数向上取整为计费单元，单元数乘三个已解析单价。

旧 `{ apiKey, metered, standard, charged, cost }` 继续按独立单价结算；仅有旧 `cost` 时三列相等。序列化时，新价格只保存 `pricing` 定义，旧价格保持旧格式。界面仅在用户修改价格后写入新格式，连接凭证修改不会转换旧价格。标准价为 0 但收费或成本非零等无法无损转换的情况，会提示重新填写价格；保存前仍执行原价格。新格式的无效版本、倍率或混合独立单价会拒绝写入，读到无效新格式也不会回退为默认或免费价格。

价格继续使用现有 `system_config` JSON，不新增数据库字段、不迁移数据。用户鉴权与限流保持生效；REST 的余额预检在解析实际价格后执行，免费服务与 `GET /v1/tools/pricing` 可在零余额下使用。日志的 `tool_pricing` 保存当次倍率快照，公开价格接口继续返回计算后的三个单价及 `cost = charged`。设置 Active 前必须配齐该引擎所需凭证（未实现引擎不可 Active）。每种工具同时只启用一个 Active Provider。

### 运维验收：Agent Tools（Playground / Simulator）

Admin 内闭环：**Tools Config → Playground（引擎）→ Simulator（Proxy）→ Request Logs**。

1. **Config**：Admin → Tools → Configuration，在“连接设置”维护凭证，在“计费规则”维护**标准价、用户倍率、供应倍率**并保存；Active 指向已配齐凭证的引擎（AI Detection 第一版为 `tencent_tms`）。修改价格并保存后 catalog JSON 应包含 `pricing: { v: 2, standard, chargedFactor, meteredFactor }`。
2. **Playground Tools**（不计费、不写 logs）：Admin → Playground → **Tools** 模式，或 Config 行内 **Test in Playground**（`?mode=tools&tool=…&provider=…`）。选工具 + **任意 catalog 引擎**（不限 Active）→ Send → 直连上游引擎，确认密钥与响应形态。
3. **Simulator Tools**（真实 Proxy）：Admin → Simulator → Kind=**Tools** → 选工具与用户 API Key → Send 打到 `{proxy}/v1/tools/{id}` → 核对响应 `cost`（= charged）与预算；**Open Request Logs**（已按该工具与所用 API Key 筛选）核对三列不同（若配置了不同单价）、`budget_spent` 仅增 charged、失败请求三列 0、`pricing_audit` v4 `fixed_tool_cost`。
4. **边界**：Playground Tools **不经** Proxy、**不扣**用户预算、**不写** `api_key_request_logs`；Simulator Tools **走** Proxy 全链路。二者共用 **`@octafuse/tool-engines`** 引擎客户端（Admin 不得再依赖 `packages/proxy`）。LLM / Image / Audio 的 Routes 模式行为不变。
5. **curl**（可选，用户 API Key，等价 Simulator）：

```bash
curl -sS "$GATEWAY_URL/v1/tools/ai-detection" \
  -H "Authorization: Bearer $USER_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"text":"sample paragraph for AI-rate detection"}'
```

与 **Proxy 错误 Webhook** 相关的键（默认不存在于种子数据，按需 `PUT` 写入即可）：

| `key` | 说明 |
|-------|------|
| `ALERT_WEBHOOK_WECOM_URL` | 企业微信群机器人 Webhook 完整 URL；非空则在该渠道告警。清空 `value` 可关闭。 |
| `ALERT_WEBHOOK_FEISHU_URL` | 飞书自定义机器人 Webhook 完整 URL；非空则在该渠道告警。清空 `value` 可关闭。 |

### `GET /admin/business-timezone`

返回当前 Admin 业务时区（IANA 名称，非法或未配置时服务端回落 `UTC`）：

```json
{ "success": true, "data": { "business_timezone": "Asia/Shanghai" } }
```

Admin UI 登录后由 `BusinessTimezoneProvider` 调用，用于时间列展示与时间范围自定义输入。

### `GET /admin/request-logs`

全库 `api_key_request_logs` 筛选分页（与按 Key 的 `/admin/keys/:id/logs` 互补）。

| 查询参数 | 说明 |
|----------|------|
| `page` | 默认 `1` |
| `page_size` | 默认 `20`，最大 `100` |
| `api_key_id` | 精确匹配 |
| `user_email` | 精确匹配 |
| `model_id` | 精确匹配 |
| `model_ids` | 逗号分隔，最多 30 个，匹配其中任一 `model_id` |
| `model_vendors` | 模型厂商 key（`models.vendor`，如 `openai`、`anthropic`），逗号分隔，最多 100 个。匹配当前模型目录里属于这些厂商的模型；与 `model_ids` 同时传时取并集 |
| `provider_id` | 精确匹配 |
| `provider_ids` | 逗号分隔，最多 30 个，匹配其中任一 `provider_id` |
| `provider_kinds` | 供应商类型（`providers.kind`，如 `DeepSeek`；`__custom__` 是自定义，`__unclassified__` 是未分类），逗号分隔，最多 100 个。同时匹配日志记录的 `provider_kind` 快照与当前供应商目录里属于这些类型的供应商；与 `provider_ids` 同时传时取并集 |
| `kinds` | 请求类型，逗号分隔，最多 30 项，多项取并集，再与其他参数按 AND 组合。取值见下表；有不认识的项返回 400 |
| `model_id_prefix` | `model_id` 前缀；`%`、`_` 和 `\` 按字面量匹配 |
| `route_group` | 精确匹配 |
| `status` | 精确匹配 |
| `start_date` / `end_date` | 过滤 `created_at`（UTC，格式：`YYYY-MM-DD HH:mm:ss`） |

`kinds` 的取值：

| 取值 | 匹配的日志 |
|------|------------|
| `model` | 全部模型请求（`provider_id` 不是 `octafuse-tools` / `octafuse-mcp`，含没有 `provider_id` 的日志） |
| `model:llm`、`model:image`、`model:asr`、`model:tts`、`model:embedding` | 某一类模型请求。类型不落库，按顺序推断：`billing_kind` → `request_operation` / `upstream_operation` → 模型目录里该模型的类型 → `audio_tokens` 计费算 `asr` → 其余算 `llm`。与管理后台请求日志列表的类型标签同一套规则 |
| `tool` | 全部 REST 工具调用（`provider_id=octafuse-tools`） |
| `tool:<id>` | 某个 REST 工具，即日志的 `model_id`，如 `tool:web-search` |
| `mcp` | 全部 MCP 工具调用（`provider_id=octafuse-mcp`） |
| `mcp:<slug>` | 某个 MCP 服务（`model_id` 以 `mcp:<slug>/` 开头）。只看其中一个工具时再加 `model_id=mcp:<slug>/<tool>` |

例如 `kinds=model:image,tool:web-search,mcp:docs` 返回图像模型请求、Web Search 调用与 `docs` 服务的 MCP 调用。

`model_vendors` 按当前模型目录解析；`provider_kinds` 同时匹配当前供应商目录与日志中的 `provider_kind` 快照，供应商删除后仍可按其快照类型筛选。模型、供应商、类型三组条件之间是 AND，例如 `model_vendors=openai&provider_kinds=__custom__` 返回自定义供应商承接的 OpenAI 模型请求。

D1 单条语句最多 100 个绑定参数：`kinds`、`model_ids`、`model_vendors`、`provider_ids`、`provider_kinds` 的取值个数，加上按模型类型筛选时模型目录里的非 LLM 模型数，合计不能超过 85，超出返回 400。Postgres / MySQL 没有这个限制。

`data` 每条日志即 **`api_key_request_logs` 行**（读接口不 JOIN `models` / `providers`；展示名依赖写入时快照列）。**`model_name`** / **`provider_name`** / **`provider_kind`** 为请求当时的模型名、供应商别名与 `providers.kind` 快照（Admin UI 结合存活供应商的 `kind_labels` 或目录 `kind_labels_by_kind` 解析本地化类型名）；**`provider_model_name`** 为上游模型 id；**`provider_key_id`** / **`provider_key_label`** / **`provider_key_fingerprint`** 为最终选用 Provider 快照（现为 **provider id / name / api_key 指纹**；0015 前旧行可能仍为历史 key 池 id）。**`request_body`** 为客户端入口侧脱敏 JSON（无提示词正文；长度有上限）。**`upstream_request_body`** 为合并路由 `custom_params` 后、与发往供应商的 wire 体结构对齐的脱敏快照（规则同 `request_body`；迁移前或旧行可能为 `null`）。**`request_protocol`**（入口）与 **`upstream_protocol`**（所选路由实际转发协议）见上文注。升级前列可能为 `null`。

### `GET /admin/request-logs/filter-options`

返回请求日志筛选栏所需的选项集合。需要 `logs.read` 权限，响应 `{ success: true, data: { models, providers, kind_labels_by_kind, routeGroups, mcp } }`：

- `providers`：当前供应商列表，每项含 `id`、`name`、`kind`、`kind_labels`（按当前供应商目录解析）。
- `kind_labels_by_kind`：目录全量预设的 `kind -> { en, zh, ja, ko }` 映射，供列表将已删除供应商日志里的 `provider_kind` 快照解析为本地化名称。
- `models` / `routeGroups` / `mcp`：各筛选面板的 `{ id, name }` 选项。

### `GET /admin/request-logs/summary`

按维度精确汇总区间内的请求日志。门户对账、成本监控等核对场景只需要合计，用它代替分页拉全量明细：一次聚合查询，耗时与日志条数无关。权限同 `/admin/request-logs`（`logs.read`）。

| 查询参数 | 说明 |
|----------|------|
| `start` / `end` | 必填，带时区的 ISO 8601（如 `2026-10-20T10:00:00.000Z`），半开区间 `[start, end)`，精度到毫秒；`start` 必须早于 `end` |
| `group_by` | 逗号分隔的维度，默认 `provider`。可选 `provider`、`model`、`user`、`provider_key`、`route_group`、`status`，可任意组合、书写顺序无关；响应按上述固定顺序回显。有重复或未知维度返回 400 |
| `provider_ids` | 逗号分隔，最多 10 个，匹配其中任一 `provider_id` |
| `model_id` | 精确匹配 |
| `model_id_prefix` | `model_id` 前缀；`%`、`_` 和 `\` 按字面量匹配 |
| `route_group` | 精确匹配 |
| `status` | 精确匹配 |
| `include_labels` | `1` 或 `true` 时附带名称快照：`user` → `user_email`，`model` → `model_name`，`provider` → `provider_name`，`provider_key` → `provider_key_label`。只对参与分组的维度输出，取组内 `MAX()`，空为 `null` |
| `limit` / `offset` | 显式分页，见下 |

没有 `provider_ids`、`model_id`、`model_id_prefix`、`route_group`、`status` 任何一个筛选条件时，区间不得超过 31 天，避免对全表无界聚合。

响应：`{ success, data, group_by, start, end, has_more }`。`data` 每组一行，包含参与分组的键（`provider_id`、`model_id`、`user_id`、`provider_key_id`、`route_group`、`status`，列值为空时为 `null`）、可选的名称快照和下列指标：

| 字段 | 说明 |
|------|------|
| `request_count` | 条数 |
| `success_count` / `error_count` / `incomplete_count` / `cancelled_count` | 对应 `status` 的条数；其他状态只计入 `request_count` |
| `input_tokens` / `output_tokens` / `cache_read_tokens` / `cache_write_tokens` / `reasoning_tokens` / `total_tokens` | Token 合计，整数 |
| `standard_cost` / `metered_cost` / `charged_cost` / `charged_wallet_cost` | 金额合计，6 位小数十进制字符串 |
| `error_metered_cost` / `error_charged_cost` | `status = 'error'` 的日志上 `metered_cost`、`charged_cost` 的合计，已包含在总额里；要「排除失败请求的 `charged_cost`」用 `charged_cost − error_charged_cost` |

所有状态的日志都计入，与明细分页口径一致。

分页：不传 `limit` 时一次返回全部分组，超过 1000 组返回 400，不会静默截断；传 `limit`（1 到 5000）后按分组键排序分页，`offset` 必须与 `limit` 一起使用，`has_more` 为 `true` 表示还有下一页。每一页都会重新执行聚合，组数很多时应优先缩小区间或换更粗的分组，而不是翻很多页。显式分页的 `group_by=provider` 汇总不补零行。

只有不分页、`group_by=provider` 且传了 `provider_ids` 时，请求的**每个** Provider 都有一行，区间内没有日志的所有指标为 0。其他情况只返回有日志的分组。

D1 的 `created_at` 是秒级文本。服务端对整秒边界省略 `.000` 后再按字典序比较，起点所在秒包含、终点所在秒不含，与 Postgres、MySQL 的半开区间结果一致。

`provider_ids` 加时间范围走索引 `(provider_id, created_at)`（迁移 0033），仅按时间范围走 `created_at` 索引；`model`、`route_group`、`status` 等分组没有专用索引，区间越长越慢。老版本网关没有这个路径，调用方应在收到 404 时回退到分页明细。

### `GET /admin/budget-audit-logs`

全库 **`user_audit_logs`** 筛选分页；左联 **`users`** 以返回用户 **`email`**（并支持按邮箱精确筛选）。路径名含 “budget” 为历史兼容，数据源已为用户级审计表。

| 查询参数 | 说明 |
|----------|------|
| `page` | 默认 `1` |
| `page_size` | 默认 `20`，最大 `100` |
| `user_id` | 精确匹配 `user_audit_logs.user_id` |
| `api_key_id` | 精确匹配 |
| `user_email` | 精确匹配（**`users.email`**，来自 JOIN） |
| `event_type` | 精确匹配（如 `usage_charge`、`period_reset`、`admin_adjust`、`key_created`、`key_revoked`、`key_deleted`、`user_created`、`user_deleted`） |
| `actor_type` | 精确匹配：`system` \| `admin` \| `service` |
| `reason_code` / `source` / `correlation_id` | 可选，精确匹配 |
| `start_date` / `end_date` | 与 **`GET /admin/request-logs`** 相同：过滤 `created_at`（`>=` / `<=`，UTC；建议格式 `YYYY-MM-DD HH:mm:ss` 或完整 ISO） |

`data` 每条为审计表列 + 来自 **`users`** 的 **`user_email`**（无关联用户时可能为 `null`）。详细语义见 [`../reference/user-audit-logs.md`](../reference/user-audit-logs.md)。

### `GET /admin/analytics/provider-options`

返回分析页所需的供应商选项与类型字典。需要 `analytics.models.read`、`analytics.providers.read` 或 `analytics.reliability.read` 任一权限，响应 `{ success: true, data, kind_labels_by_kind }`：

- `data`：当前存活供应商列表，每项为 `{ id, name, kind, kind_labels }`。
- `kind_labels_by_kind`：目录全量预设的 `kind -> { en, zh, ja, ko }` 映射，供分析表格解析已删除供应商统计行上的 `provider_kind` 快照。

### `GET /admin/analytics/models`

| 查询参数 | 说明 |
|----------|------|
| `start_date` / `end_date` | 可选；默认约最近 7 天；开始时间最早不早于结束时间前 **180 天**（`clampAnalyticsRange`） |
| `tag` | 可选；非空时只统计带该 `model_tags.tag` 的模型 |
| `provider_id` | 可选；Provider 精确匹配 |
| `user_email` | 可选；用户邮箱精确匹配 |
| `user_id` | 可选；用户 UUID 或 `ext:` 路由（解析后过滤 `rl.user_id`） |
| `api_key_id` | 可选；API Key UUID 精确匹配 |

响应：`{ success, data: [...], tags: string[] }`（`tags` 为库内全部 distinct 标签，供筛选 UI）。

`data` 每行除用量、成本与可靠性字段外，含缓存、TTFT 与质量聚合。TTFT 来自 `api_key_request_logs.first_reasoning_token_ms` / `first_token_ms`：

| 字段 | 说明 |
|------|------|
| `cache_read_tokens` / `cache_write_tokens` | 区间内 prompt cache 读/写 token 合计 |
| `cache_hit_rate` | 缓存命中率（%）：`cache_read_tokens / input_tokens`（`input_tokens` 已含 cache 分量） |
| `avg_first_reasoning_token_ms` | 平均 TTFT (reasoning)：请求起点 → 首个 reasoning/thinking chunk |
| `avg_first_token_ms` | 平均 TTFT (content)：请求起点 → 首个 content/tool chunk |
| `avg_effective_ttft_ms` | 有效 TTFT：`AVG(COALESCE(first_reasoning_token_ms, first_token_ms))`，用户感知首响应 |
| `avg_reasoning_phase_ms` | reasoning → content 过渡阶段平均时长（两者均非空时） |
| `reasoning_ttft_rate` | 含 reasoning TTFT 的请求占比（%） |
| `content_ttft_rate` | 含 content TTFT 的请求占比（%） |
| `failover_request_count` | `upstream_failover_count > 0` 的请求数 |
| `failover_request_rate` | 上述请求数 / 总请求数 × 100，范围 0–100% |
| `stream_sample_count` | `status = success` 且 `stream_duration_ms > 0` 的样本数 |
| `stream_tokens_per_second` | 仅在上述样本上计算 `SUM(output_tokens) * 1000 / SUM(stream_duration_ms)`；无样本为 `null` |

`failover_rate` 仍是转移事件数 / 请求数 × 100，可能超过 100%。`tokens_per_second` 仍按全部有流式时长的请求聚合。新接入方应使用上表中的请求占比和流式样本字段。D1、Postgres 与 MySQL 口径一致。

### `GET /admin/analytics/providers`

| 查询参数 | 说明 |
|----------|------|
| `start_date` / `end_date` | 同上 |
| `tag` | 可选；非空时只统计带该 `model_tags.tag` 的模型 |
| `model_id` / `route_group` | 可选；钻取过滤 |

响应：`{ success, data: [...], tags: string[] }`；`data` 行字段与 **models** 分析相同（含上表 TTFT 与质量字段），按最终 `provider_id` 分组。未归属供应商的请求不计入；重试链中的前序失败也不拆成独立样本，因此这里的成功率不是上游逐次尝试可用率。

### `GET /admin/analytics/users`

| 查询参数 | 说明 |
|----------|------|
| `start_date` / `end_date` | 同上 |
| `email` | 可选，`user_email` **模糊**匹配（`LIKE %...%`） |

`data` 另含 `success_count`（`status = success` 的请求数）。`budget_*` 与 `wallet_*` 是账户当前值，不是所选区间的历史余额。用户按日志中的 `user_email` 聚合。

### `GET /admin/analytics/keys`

按用户下 **API Key** 聚合 `api_key_request_logs`（含当前 0 用量的 Key）。删除后 `api_key_id` 被置空的历史日志归入 `api_key_id = null` 行。`spend` 以 `charged_cost` 为准，**不是** `GET /admin/keys/:id` 上的用户级 `spend`。

| 查询参数 | 说明 |
|----------|------|
| `start_date` / `end_date` | 同上 |
| `user_id` | **必填**；用户 UUID 或 `ext:` 路由 |

`data` 每行：`api_key_id`、`key_name`、`request_count`、`input_tokens`、`output_tokens`、`charged_cost`、`metered_cost`、`standard_cost`、`distinct_models`、`last_active_at`、`success_count`、`error_count`、`success_rate`。

### `GET /admin/analytics/reliability`

| 查询参数 | 说明 |
|----------|------|
| `start_date` / `end_date` | 同上 |

响应 `data`：`providers`（按 `provider_id`）、`modelProviders`（按 `model_id` + `provider_id`）、`recentErrors`。

`providers` 与 `modelProviders` 另含 `failover_request_count`、`failover_request_rate`；`failover_rate` 含义不变。归属规则与供应商用量相同：按日志最终 `provider_id` 统计，不代表上游逐次尝试可用率。

这两类行还含与模型、供应商用量相同的首 Token 聚合：`avg_first_reasoning_token_ms`、`avg_first_token_ms`、`avg_effective_ttft_ms`、`avg_reasoning_phase_ms`、`reasoning_ttft_rate`、`content_ttft_rate`。口径见上文 `GET /admin/analytics/models`。没有首 Token 样本时平均值为 `null`。

`recentErrors` 为所选区间（仍受 180 天上限约束）内最近 10 条 `status = error` 日志，字段与全局请求日志相同，不含上述聚合。

### 删除模型的路由约束

`DELETE /admin/models/:id`（公开管理前缀 `/api/admin/models/:id`）仅删除无关联路由的模型。仍有任何路由（包括停用路由）时返回 `409`，不再级联删除路由。需先通过 `GET /admin/routes?model_id=...` 查看引用，并通过路由删除接口逐条移除；不存在的模型返回 `404`。数据库写入时再次检查引用，避免检查之后新建路由被误删；模型标签和空路由池/入口按现有外键级联清理。
