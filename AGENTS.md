# AGENTS.md

本文件给各类 coding agent。人类开发者读 [README.md](README.md) 和 [docs/README.md](docs/README.md)。

Octafuse Gateway 是 AI 网关：`packages/proxy` 是代理服务，`packages/admin` 是管理后台，共享 `@octafuse/core`。SoloEnt 国际区与中国区当前部署都是 **Docker + Postgres**（区内代理服务与管理后台共用本区库）。Cloudflare / D1 仍是本仓库支持的其他运行后端。

## 命令

在仓库根执行：

```bash
npm ci
cp .env.example .env
npm run dev:proxy:node          # 代理服务 :8787
npm run dev:admin:node          # 管理后台 :8789
npm run db:migrate:pg           # 按目标环境应用 Postgres 迁移
npm run test:gateway:postgres-smoke
```

本地 D1 预览仍可用 `npm run dev:proxy` / `npm run dev:admin`。Docker 见 `docker/compose/node-pg.yml` 与 [docs/operators/deployment/docker.md](docs/operators/deployment/docker.md)。

## 改完要检查

- 改了 `packages/admin`、`packages/core`、`packages/proxy`、`Dockerfile*` 或 `docker/**`，完成前在仓库根运行 `npm run typecheck:admin`。全仓 `npm run typecheck` 已包含此项，Docker 冒烟不能替代类型检查。
- 平时不要新增 `.changeset/*.md`。用户可见变更写根目录 `CHANGELOG.md` 开头的 `## Unreleased`。只有明确做发版准备时，才根据 Unreleased 生成 changeset，并从 `CHANGELOG.md` 删掉 Unreleased。**纯 `catalog/**` 目录预设条目增改无需写 `CHANGELOG.md` Unreleased**（合入 `develop` 后自动同步官网发布，不绑定 Gateway 发版）。
- 改了 `catalog/**`（供应商、模型、供应商模型映射、厂商字典、远程 MCP 预设），完成前在仓库根运行 `npm run check:catalog`；规范与字段约束见 [catalog/README.md](catalog/README.md)。
- 改中文用户文档时遵守 [.cursor/rules/chinese-documentation-terminology.mdc](.cursor/rules/chinese-documentation-terminology.mdc)：正文用中文，英文 UI 名在首次出现时括注，配置 ID、API 路径、字段名保持代码格式。
- 管理后台的目录、命令、国际化和 Docker 构建陷阱见 [packages/admin/AGENTS.md](packages/admin/AGENTS.md)。
- 技术改动按 [文档分工](docs/CONVENTIONS.md#11-与官网仓库的关系)同步更新主文档，运行 `npm run test:docs`。发版时按[官网影响检查](docs/maintainers/release-versioning.md#官网文档影响检查)列出受影响的双语指南、示例与截图。

## 边界

- 不要提交 `.env`、密钥或生产主密钥。
- MySQL 迁移中新建表须显式声明 `DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`，字段不单独指定排序规则。
- 门户私有的 key 分类（例如 `metadata.soloent_kind`）由门户写入和解释。不要写进 Gateway 文档，也不要让代理服务解释这些键。
- 历史发布说明、迁移 runbook、`CHANGELOG.md` 里的旧事实不要改写成当前版本的语义。

## Gateway 开发与审查导航

按任务选读下列主题。验证命令和单测发现范围见[本地开发与测试](docs/developers/local-development.md#8-目录模板与单测)。其他主题从[开发索引](docs/developers/README.md)查找。维护文档时遵循[文档分层与脱敏规范](docs/CONVENTIONS.md)，接口字段与校验见 [API 契约](docs/developers/api/README.md)，配置生效与缓存见[系统配置](docs/developers/reference/system-config.md)，路由结构见[路由拓扑](docs/developers/architecture/route-topology.md)。

- **请求准入**。参照[请求限流](docs/developers/api/user.md#4-请求限流key--用户-rpm)，分别核对 Key 和用户两层配置。遇到 429 先看[错误码](docs/developers/api/error-codes.md)，确认是否已调用上游。
- **后台配置**。从[配置读写约定](docs/developers/api/admin.md#配置读写约定)核对[权限实现](docs/developers/reference/admin-rbac-implementation.md)和[权限测试](docs/developers/reference/admin-rbac-testing.md)，区分读取脱敏、保存权限和缓存生效时机。
- **请求转发**。参照[代理请求生命周期](docs/developers/architecture/proxy-request-lifecycle.md)和[适配器与驱动](docs/developers/architecture/adapters-and-drivers.md)，分别核对客户端入参、路由参数合并及协议转换后的上游请求、上游响应和客户端结果。遇到 `stream: true` 返回 JSON，先区分非 2xx 错误、实际发出的非流式请求和上游成功响应降级。
- **余额与扣费**。从[用户与额度模型](docs/developers/architecture/user-keys-data-model.md#周期额度与永久额度)对照准入、结算快照和实际写入，核对请求日志、两个额度池和[用户审计](docs/developers/reference/user-audit-logs.md)。
- **取消与计费**。参照[流式计费与取消](docs/developers/reference/streaming-billing.md)，按断开时机分别验证首事件前的 `drain`、`cancel` 和首事件后的共同行为。区分响应头、注释心跳、协议初始化事件与首个可见文字。分别核对等待上限、实际用量、用户扣费和请求日志，不能仅凭界面出字或 HTTP 状态判断。
- **异常策略**。参照[错误处理矩阵](docs/developers/architecture/error-handling-matrix.md)，核对生效的错误分类、切换开关与次数、可用候选和熔断配置。区分单次上游尝试与整次请求的结果，分别评估同次故障转移、跨请求熔断和最终响应。客户端取消与已发生的上游故障可能同时存在。
- **静态目录维护（`catalog/`）**。供应商（`providers.json`）、模型（`models/*.json`）、供应商模型映射（`provider-models/*.json`）、厂商字典（`vendors.json`）与远程 MCP 预设（`mcp-servers.json`）统一维护在本仓 `catalog/`（不要直接改 `octafuse-website/catalog/`），所有目录 PR 按贡献规则指向 `develop`。字段规范与约束见 [catalog/README.md](catalog/README.md)，细则分见 [模型样例](catalog/examples/README.md)、[供应商导入模板](docs/developers/reference/provider-import-presets.md#维护约定) 与 [MCP 聚合入口](docs/developers/architecture/mcp-gateway.md#接入参考)；修改后必跑 `npm run check:catalog`。
- **运行环境**。涉及流、断连或超时时，说明验证使用的运行时和模拟边界。涉及 SoloEnt 部署时优先核对 Node.js 与 Postgres 路径，避免把单一运行时的表现推及所有后端。
