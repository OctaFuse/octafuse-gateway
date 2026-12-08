---
"octafuse": minor
"@octafuse/core": minor
"@octafuse/tool-engines": minor
"@octafuse/proxy": minor
"@octafuse/admin": minor
---

OctaFuse Gateway v2.22.0 为管理后台带来完整的角色与账号权限体系（RBAC），将请求日志与用量/可靠性分析查询彻底解耦业务表关联，并统一从官网加载模型与供应商导入目录、支持自动汇率换算与停用供应商快速测试，同时为自定义供应商引入可识别的几何图标与分析页定时刷新能力。本版有两条必须先于服务执行的新增迁移 0039 和 0040，分别用于 RBAC 表结构与请求日志 `provider_kind` 快照。

### Proxy

- **请求日志记录供应商类型快照**：代理侧写入 `api_key_request_logs` 时同步落库 `provider_kind`（覆盖对话、图像、音频及实时语音等请求入口），删除供应商后历史日志与报表仍保留类型快照。

### Admin

- **角色与账号权限体系（RBAC）**：管理后台新增「角色与账号」与「权限审计」模块，内置拥有全部后台权限的 `administrator` 角色，环境账号作为唯一超级管理员；权限矩阵按侧栏分组对齐并收拢为只读 / 读写两档，支持分段按钮、分组快捷操作与「仅看已授权」筛选，支持按权限子集约束自由创建分层子管理员角色。
- **独立敏感明文权限与维护收口**：供应商（`providers.secrets.read`）、REST 服务（`rest.secrets.read`）、MCP 服务（`mcp.secrets.read`）与系统配置（`config.secrets.read`）各自独立控制敏感凭据明文查看，依赖所属模块读权限；业务 API Key 与集成密钥分别随 `user_keys.read`、`admin_keys.read` 返回明文；系统维护功能收口至「系统配置」并复用 `config.read` / `config.write`；调试台与模拟器改用 `routes.write`，导入目录改用 `providers.read` / `models.read`。
- **日志与分析查询解耦及刷新控件**：D1 / Postgres / MySQL 三端请求日志与分析查询移除对 `providers`、`models`、`users`、`api_keys` 等表的跨表 SQL `JOIN`，改为应用层批量补全并支持按已删供应商的类型快照筛选；模型用量、供应商用量、用户用量和可靠性 4 个分析页新增手动与自动刷新控件（关闭 / 10s / 30s / 1m / 5m），同时修正 REST 与 MCP 服务报表归类并优化可靠性页表格排版与审计日志变更可视化。
- **官网目录统一加载与汇率换算**：移除仓内模型与供应商导入模板副本，统一从官网目录加载（不覆盖已导入模型），官网目录新增 `minimax-m4` 模板并补齐腾讯云 TokenHub、百炼、月之暗面 / Kimi Code、小米 Token Plan、阶跃星辰等区域供应商的模型发现地址；模型导入与同步支持按 `system_config.USD_TO_CNY_RATE`（默认 `7`）自动换算缺失的 USD / CNY 刊例价并校验非法价格。
- **供应商、路由测试与自定义图标**：路由「快速测试」与调试台支持直连测试停用中的供应商（线上代理仍严格隔离）；自定义（及未分类）供应商基于 ID 确定性生成高区分度对称几何徽标，新建或复制时支持实时预览与随机切换，保存后在供应商卡片、路由拓扑与粘性会话标识间保持一致；同步优化供应商卡片、模型卡片、MCP 工具列表及导入弹窗交互。

### 文档与维护

- **部署与迁移文档**：更新 Cloudflare 首次部署指南，补充 Workers Free 部署步骤与管理后台包体积排查方法；补充迁移 `0039` 与 `0040` 的运维说明，D1 → Postgres 数据迁移脚本同步补齐 RBAC 相关表登记。

### 升级说明

- **数据库迁移**：必须按顺序应用 **0039**（管理后台 RBAC 表结构、`admin_sessions.admin_user_id` 列及存量集成密钥旧权限名改写）与 **0040**（`api_key_request_logs.provider_kind` 可空列，D1 同步创建创建时间表达式索引），先于同版本 Proxy 与 Admin 执行；D1、Postgres、MySQL 均有对应脚本。详见 [0039 迁移说明](docs/operators/migrations/0039-admin-rbac.md) 与 [0040 迁移说明](docs/operators/migrations/0040-request-log-provider-kind.md)。
- **配置变更**：无新增必填环境变量；目录汇率换算复用 `system_config.USD_TO_CNY_RATE`（默认值 `7`）。
- **兼容性**：既有管理后台会话（`admin_user_id IS NULL`）升级后继续有效，仍按环境账号校验；存量集成密钥中的 `oauth.*`、`maintenance.*`、`analytics.read` 会在 `0039` 迁移时自动改写为新权限码，`playground.execute` 不再生效，需要时请改授 `routes.write`。
- **建议操作**：先在维护窗口备份并依次执行 `0039`、`0040`，再将 `proxy` / `admin` / `migrate` 三镜像更新至 `v2.22.0` 后滚动重启；升级后抽查环境超管登录、角色权限矩阵、请求日志/分析页筛选与供应商导入目录。
