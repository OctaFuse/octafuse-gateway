# 部署与运维文档

这里面向负责把 Gateway 跑在生产环境、升级、迁移、排障和维护运行时的人。

## 部署

| 场景 | 文档 |
|------|------|
| 部署模式总览（Cloudflare 默认） | [deployment/README.md](./deployment/README.md) |
| Cloudflare 外部用户快速部署 | [deployment/cloudflare-quickstart.md](./deployment/cloudflare-quickstart.md) |
| Cloudflare Worker + Admin + D1（运维） | [deployment/cloudflare.md](./deployment/cloudflare.md) |
| Docker / 自托管 / Postgres / MySQL | [deployment/docker.md](./deployment/docker.md) |

## 迁移与切换

| 场景 | 文档 |
|------|------|
| 维护窗口里让推理请求收到友好的 503（数据迁移前冻结写入） | [maintenance-mode.md](./maintenance-mode.md) |
| 从 D1 切到 Postgres：照着执行的操作手册（命令可直接复制） | [migrations/d1-postgres-cutover-runbook.md](./migrations/d1-postgres-cutover-runbook.md) |
| D1 与 Postgres 之间 ETL、对账和切换 | [migrations/d1-postgres-cutover.md](./migrations/d1-postgres-cutover.md) |
| 1.11.x → 2.0：单键 Provider + 路由拓扑（迁移 0015 / 0016） | [migrations/single-provider-key-cutover.md](./migrations/single-provider-key-cutover.md) |
| 2.1.2 → 2.2.0：Gemini operation 收敛（迁移 0017） | [migrations/gemini-models-generate-cutover.md](./migrations/gemini-models-generate-cutover.md) |
| 2.1.2 → 2.2.0：Route Pool 按 priority 层覆盖策略（迁移 0018） | [migrations/route-pool-tier-strategies-cutover.md](./migrations/route-pool-tier-strategies-cutover.md) |
| 2.1.2 → 2.2.0：路由策略 canonical ID 硬切换（迁移 0019） | [migrations/route-strategy-canonical-ids-cutover.md](./migrations/route-strategy-canonical-ids-cutover.md) |
| 2.2.0 → 2.3.0：Route Pool Provider Sticky（迁移 0020） | [migrations/route-pool-sticky-routing-cutover.md](./migrations/route-pool-sticky-routing-cutover.md) |
| 2.2.0 → 2.3.0：路由策略展示对齐 ID 硬切换（迁移 0021：`hash_affinity` / `weight_priority`） | [migrations/route-strategy-display-ids-cutover.md](./migrations/route-strategy-display-ids-cutover.md) |
| 2.3.0 → 2.4.0：音频字符、具名 Admin Key 与审计索引（迁移 0022–0025） | [2.4.0 发布说明](../releases/2.4.0.md#升级说明) |
| 2.6.0 → 2.7.0：用户级模型计费倍率（迁移 0026） | [2.7.0 发布说明](../releases/2.7.0.md#升级说明) |
| 2.7.0 → 2.8.0：周期额度与永久额度拆分（迁移 0027） | [2.8.0 发布说明](../releases/2.8.0.md#升级说明) · [0027 迁移说明](./migrations/0027-user-wallet-credit.md) |
| 2.8.0 → 2.9.0：密钥与用户两层限流、请求入口 Host（迁移 0028） | [0028 迁移说明](./migrations/0028-key-rate-limit-and-ingress.md) |
| 2.11.0 → 2.12.0：供应商类型与账号别名唯一约束（迁移 0029，D1 重建表期间暂停写入） | [2.12.0 升级说明](../../CHANGELOG.md#2120) |
| 2.14.0 → 2.15.0：MCP 服务与目录快照（迁移 0030） | [migrations/0030-mcp-servers.md](./migrations/0030-mcp-servers.md) |
| 2.15.0 → 2.16.0：介绍改为静态目录，库内列改为备注（迁移 0031） | [migrations/0031-catalog-notes.md](./migrations/0031-catalog-notes.md) |
| 2.16.0 → 2.17.0：DashScope 语音适配器按系列拆分（迁移 0032） | [migrations/0032-dashscope-audio-adapters.md](./migrations/0032-dashscope-audio-adapters.md) |
| 2.16.0 → 2.17.0：请求日志按 Provider 与时间检索（迁移 0033） | [migrations/0033-request-log-provider-index.md](./migrations/0033-request-log-provider-index.md) |
| 2.17.0 → 2.18.0：粘性绑定记录明文 affinity_key（迁移 0034，须先于 Proxy 执行） | [migrations/0034-sticky-binding-affinity-key.md](./migrations/0034-sticky-binding-affinity-key.md) |
| 2.17.0 → 2.18.0：OAuth 访问令牌独立成表 `oauth_access_tokens`（迁移 0035，须先于 Proxy / Admin 执行） | [migrations/0035-oauth-access-tokens.md](./migrations/0035-oauth-access-tokens.md) |
| 内置 OAuth 授权服务器：应用目录、动态注册、刷新令牌（迁移 0036，须先于 Proxy / Admin 执行；切换步骤见文内） | [migrations/0036-oauth-authorization-server.md](./migrations/0036-oauth-authorization-server.md) |
| OAuth 机密客户端、手工客户端与客户端元数据文档（迁移 0037，须先于 Proxy / Admin 执行） | [migrations/0037-oauth-client-credentials.md](./migrations/0037-oauth-client-credentials.md) |
| 供应商默认请求参数（迁移 0038，须先于 Proxy / Admin 执行） | [migrations/0038-provider-custom-params.md](./migrations/0038-provider-custom-params.md) |
| 管理后台角色、账号与权限审计（迁移 0039，须先于 Admin 执行） | [migrations/0039-admin-rbac.md](./migrations/0039-admin-rbac.md) |
| 请求日志供应商类型快照与查询解耦（迁移 0040，须先于 Proxy / Admin 执行） | [migrations/0040-request-log-provider-kind.md](./migrations/0040-request-log-provider-kind.md) |
| MiniMax 生图旧版能力迁移与适配器名称统一（迁移 0041，含存量 `image-01*` 路由时须先于 Proxy / Admin 执行） | [migrations/0041-minimax-image-legacy-operation.md](./migrations/0041-minimax-image-legacy-operation.md) |
| 公开模型列表活跃路由检索索引（迁移 0042，只加索引，顺序不限） | [migrations/0042-model-routes-status-index.md](./migrations/0042-model-routes-status-index.md) |
| 集成密钥按管理员归属隔离（迁移 0043，须先于 Admin 执行） | [migrations/0043-admin-api-key-owner.md](./migrations/0043-admin-api-key-owner.md) |
| MCP 上游 OAuth 授权存储（迁移 0044，须先于代理服务和管理后台执行） | [migrations/0044-mcp-upstream-oauth.md](./migrations/0044-mcp-upstream-oauth.md) |
| User audit 兼容导出移除说明 | [migrations/user-audit-legacy-exports.md](./migrations/user-audit-legacy-exports.md) |

升级到 **2.3.0** 时应在同一维护窗口内按 **0020 → 0021 → 同版本 Proxy / Admin 部署**执行；0021 无旧策略 ID 别名，禁止新旧版本混跑。

升级到 **2.7.0** 时须确保迁移已执行到 **0026**。若当前为 2.3.0，需要依次执行 0022–0026；更早版本还应先完成上表中的前序迁移。随后统一部署 v2.7.0 的 Proxy、Admin 与 migrate 镜像。未配置 `charged_cost_factors` 的用户行为保持不变。

升级到 **2.8.0** 时必须应用 **0027**。v2.8.0 服务会直接读取新列，请在维护窗口内备份并暂停请求及额度写入，先执行 0027，再立即部署同版本 Proxy / Admin；禁止新旧版本混跑。服务核验通过后，门户再改用 `POST /api/admin/users/:id/wallet/credit`，不要再通过累加 `budget_max` 发放购买额度。上线前请按数据库运行 [0027 迁移说明](./migrations/0027-user-wallet-credit.md) 中的只读审计脚本。

## 本地演练

本地 D1、Node + Postgres、Node + MySQL 的组合启动方式放在开发者文档中：[developers/local-development.md](../developers/local-development.md)。

发布版本、Changesets 和 GHCR 镜像发布见 [maintainers/release-versioning.md](../maintainers/release-versioning.md)。
