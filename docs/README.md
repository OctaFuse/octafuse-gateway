# Octafuse Gateway 文档

已发布版本的操作教程和截图见[中文官网](https://octafuse.dev/zh/docs/)和[英文官网](https://octafuse.dev/en/docs/)。仓内文档与当前代码一起维护。排查生产问题时，先切换到实际部署版本的标签。

## 读者入口

| 你是谁 | 入口 | 主要内容 |
|--------|------|----------|
| 使用者 / 管理员 | [users/](./users/) | 本地启动、配置依赖、最小请求与技术索引 |
| 开发者 / 集成方 | [developers/](./developers/) | API 契约、系统集成、本地开发、架构与行为语义 |
| 部署 / 运维者 | [operators/](./operators/) | Cloudflare、Docker、数据库迁移与切换 |
| 项目维护者 | [maintainers/](./maintainers/) | 发版、Changesets、镜像发布、文档规范 |

## 推荐路径

| 目标 | 从这里开始 |
|------|------------|
| 先跑起来并完成一次调用（本地 D1 → Cloudflare 上云） | [users/quickstart.md](./users/quickstart.md) |
| 理解 Gateway 能力和核心概念 | [users/features.md](./users/features.md) |
| 部署后在管理后台配置供应商（Provider）、路由（Routes）、用户 API 密钥 | [users/configuration.md](./users/configuration.md) |
| 把已有 AI 客户端接到 Gateway | [users/connect-clients.md](./users/connect-clients.md) |
| 用 Gateway 接入自己的门户、后台或 SaaS | [developers/integration.md](./developers/integration.md) |
| 查代理服务（Proxy）/ 管理后台 API | [developers/api/README.md](./developers/api/README.md) |
| 按标准化错误码处理用户侧失败 | [developers/api/error-codes.md](./developers/api/error-codes.md) |
| 本地二开或贡献代码 | [developers/local-development.md](./developers/local-development.md) |
| 部署到生产环境 | [operators/deployment/README.md](./operators/deployment/README.md) |
| Cloudflare 外部一键上云 | [operators/deployment/cloudflare-quickstart.md](./operators/deployment/cloudflare-quickstart.md) |

## Canonical 文档（改一处即可）

| 主题 | 权威文档 |
|------|----------|
| 运行时 × 数据库矩阵 | [developers/architecture/runtime-data.md](./developers/architecture/runtime-data.md) |
| 使用者最短路径 | [users/quickstart.md](./users/quickstart.md) |
| CF 首次上云 | [operators/deployment/cloudflare-quickstart.md](./operators/deployment/cloudflare-quickstart.md) |
| CF 运维 / Workers Builds | [operators/deployment/cloudflare.md](./operators/deployment/cloudflare.md) |
| Docker / PG / MySQL 自托管 | [operators/deployment/docker.md](./operators/deployment/docker.md) |
| 下游集成 env | [developers/integration.md](./developers/integration.md) |
| 文生图模型（入口、目录与计费） | [developers/reference/image-models.md](./developers/reference/image-models.md) |
| 2.0 路由拓扑：请求入口（Request Surface）→ 路由池（Route Pool）→ 上游目标（Upstream Target） | [developers/architecture/route-topology.md](./developers/architecture/route-topology.md) |
| 路由策略（hash_affinity / weighted_random / …） | [developers/reference/route-strategies.md](./developers/reference/route-strategies.md) |
| Proxy 异常处理、故障转移、熔断与告警矩阵 | [developers/architecture/error-handling-matrix.md](./developers/architecture/error-handling-matrix.md) |
| 系统配置（`system_config`）与热生效机制 | [developers/reference/system-config.md](./developers/reference/system-config.md) |
| 流式传输、上游超时与计费语义 | [developers/reference/streaming-billing.md](./developers/reference/streaming-billing.md) |
| 2.0 升级（单键供应商 + 路由拓扑，0015 / 0016） | [operators/migrations/single-provider-key-cutover.md](./operators/migrations/single-provider-key-cutover.md) |
| 2.2.0 升级（Gemini / 按层策略 / canonical ID，0017–0019） | [operators/README.md](./operators/README.md#迁移与切换) |
| 2.3.0 升级（供应商粘性（Provider sticky）/ 展示 ID 对齐，0020–0021） | [operators/README.md](./operators/README.md#迁移与切换) |
| 2.4.0 升级（音频字符 / 具名 Admin Key / 审计索引，0022–0025） | [releases/2.4.0.md](./releases/2.4.0.md#升级说明) |
| 2.7.0 升级（用户级模型计费倍率，0026） | [releases/2.7.0.md](./releases/2.7.0.md#升级说明) |
| 2.8.0 升级（周期额度 + 永久额度，0027） | [releases/2.8.0.md](./releases/2.8.0.md#升级说明) |
| 2.15.0 升级（MCP 服务与目录快照，0030） | [operators/migrations/0030-mcp-servers.md](./operators/migrations/0030-mcp-servers.md) |
| 2.16.0 升级（介绍改为静态目录，库内列改为备注，0031） | [operators/migrations/0031-catalog-notes.md](./operators/migrations/0031-catalog-notes.md) |
| 2.17.0 升级（DashScope 语音适配器拆分，0032） | [operators/migrations/0032-dashscope-audio-adapters.md](./operators/migrations/0032-dashscope-audio-adapters.md) |
| 2.17.0 升级（请求日志 Provider 索引，0033） | [operators/migrations/0033-request-log-provider-index.md](./operators/migrations/0033-request-log-provider-index.md) |
| 2.18.0 升级（粘性绑定列出用户，0034） | [operators/migrations/0034-sticky-binding-affinity-key.md](./operators/migrations/0034-sticky-binding-affinity-key.md) |
| 2.18.0 升级（OAuth 访问令牌，0035） | [operators/migrations/0035-oauth-access-tokens.md](./operators/migrations/0035-oauth-access-tokens.md) |
| 内置 OAuth 授权服务器（0036） | [operators/migrations/0036-oauth-authorization-server.md](./operators/migrations/0036-oauth-authorization-server.md) |
| OAuth 机密客户端、手工客户端与客户端元数据文档（0037） | [operators/migrations/0037-oauth-client-credentials.md](./operators/migrations/0037-oauth-client-credentials.md) |
| 供应商默认请求参数（0038） | [operators/migrations/0038-provider-custom-params.md](./operators/migrations/0038-provider-custom-params.md) |
| 文档规范 | [CONVENTIONS.md](./CONVENTIONS.md) |

## 文档规范

- 文档边界、敏感信息和占位符规则见 [CONVENTIONS.md](./CONVENTIONS.md)。
- 官网仓库 `octafuse-website` 维护中英文教程、截图和公开目录，技术参考链接到本仓正式版本。
- 示例 HTTP 请求集中放在 [examples/](../examples/)；文档中只保留最小必要片段。
- 截图等静态资源放在 [assets/](./assets/)。
