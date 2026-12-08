# 0039：管理后台角色、账号与权限审计

三库脚本：`packages/core/migrations-{d1,postgres,mysql}/0039_admin_rbac.sql`。Postgres 脚本会设置 `search_path` 为 `octafuse_gateway`。D1 脚本额外创建 `admin_rbac_revision` 表用于并发修订号校验。

## 变更

新增管理后台角色与账号体系（RBAC）表结构，扩展会话表关联并迁移存量集成密钥权限码：

- 新增表 `admin_roles`：保存角色定义及 `is_builtin`、`version` 乐观锁字段，并预置内置 `administrator` 角色（`is_builtin = TRUE`，有效权限由代码 `ALL_ROLE_PERMISSIONS` 动态决定，不写入 `admin_role_permissions`）。
- 新增表 `admin_users`：保存管理账号、`password_hash`、`role_id` 外键（`ON DELETE RESTRICT`）及 `status` / `version`。
- 新增表 `admin_role_permissions`：保存各非内置角色的权限码分配（`CHECK (perm_code <> '*')`，`ON DELETE CASCADE`）。
- 新增表 `admin_rbac_audit`：保存角色与账号变更审计记录及时间/目标索引。
- 新增表 `admin_rbac_revision`（仅 D1）：单行乐观并发修订计数器（初始 `revision = 0`）。
- `admin_sessions` 新增可空列 `admin_user_id`（关联 `admin_users(id)`）及索引 `idx_admin_sessions_employee`。已有环境控制台会话该列保持 `NULL`，升级后继续按环境账号校验，不会中断当前登录态。
- 更新 `admin_api_keys.permissions_json` 中的历史旧权限码：`oauth.consent` / `oauth.write` → `mcp.write`，`oauth.read` → `mcp.read`，`maintenance.read` → `config.read`，`maintenance.write` → `config.write`，`analytics.read` → `analytics.models.read`、`analytics.providers.read`、`analytics.users.read`、`analytics.reliability.read`；`playground.execute` 不自动迁移且不再生效，需要时请改授 `routes.write`。

配套的功能：

- Admin 新增「角色与账号」与「权限审计」管理页面（仅环境超级管理员可管理 RBAC 与集成密钥），权限按侧栏分组对齐并分为只读与读写两档。
- 供应商（`providers.secrets.read`）、REST 服务（`rest.secrets.read`）、MCP 服务（`mcp.secrets.read`）与系统配置（`config.secrets.read`）的敏感明文查看权限各自独立，依赖所属模块的读取权限。
- 系统维护功能整合至「系统配置」，调试台与模拟器改用 `routes.write`，导入目录改用 `providers.read` / `models.read`。

## 步骤

1. 备份后对目标库执行对应 `0039_admin_rbac.sql`（或官方 migrate）。若本周期内预发/测试库曾跑过早期开发版 `0039`，请核对集成密钥与角色的 `*.secrets.read` 权限码是否已对齐最新实现。
2. 再部署 `v2.22.0` 的 Admin（以及同版本 Proxy）。

顺序有要求：新版 Admin 启动、鉴权与 RBAC 管理接口会读写上述新表和 `admin_sessions.admin_user_id`，列或表不存在时将报错。旧版 Admin 配合已迁移的库可正常容忍新增表与可空列。

## 回滚

先回退 Admin（及同版本 Proxy）。注意 `admin_api_keys.permissions_json` 的权限码改写无法通过删表自动还原，如需恢复旧权限码请从迁移前备份还原 `admin_api_keys` 表。新增的 RBAC 表可以保留；确需删除时，需先移除 `admin_sessions.admin_user_id` 列及其索引/外键约束，再按依赖逆序删除 `admin_rbac_audit`、`admin_role_permissions`、`admin_users`、`admin_roles`（以及 D1 的 `admin_rbac_revision`），会丢失已创建的管理账号、角色与权限审计记录，请先导出。
