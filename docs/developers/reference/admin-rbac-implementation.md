# 管理后台员工与角色实现

## 入口与授权

| 入口 | 行为 |
| --- | --- |
| `/gateway/rbac/roles` | 左侧选择角色，右侧通过「账号」「权限」页签管理成员账号与角色权限；「全部账号」支持跨角色搜索与账号管理。需要 `rbac.read`（写操作需 `rbac.write`）。 |
| `/gateway/rbac/staff` | 别名入口，进入「全部账号」视图。 |
| `/gateway/rbac/audit` | 权限审计列表，支持按操作类型、结果、操作者、目标与时间范围（按业务时区）筛选；展开可查看字段前后值、权限增减与原始记录。需要 `rbac.audit.read`。 |
| `/api/admin/rbac/*` | 仅限浏览器会话（控制台超管或员工）访问，拒绝集成密钥调用。写入时在事务内重新读取操作者与目标对象，校验权限、管理范围与 `expectedVersion`，并写入权限审计。 |
| `/api/admin/me/permissions` | 返回当前会话的有效权限清单及账号/角色展示信息（`username`、`displayName`、`roleName`），供侧栏导航、账号区展示与页面按钮判断。 |

控制台超管（`type = 'console'`）与预置系统管理员（`role_id = 'administrator'`）均拥有全部后台权限；普通员工角色按所授权限执行访问控制。持有 `rbac.write` 的自定义角色受权限子集约束：只能管理或分配权限完全被自身权限集覆盖的非内置角色，不可修改/删除/分配 `administrator`，也不可给自己改派角色。

## 数据模型与预置角色

`0039_admin_rbac.sql` 建立 `admin_roles`、`admin_users`、`admin_role_permissions`、`admin_rbac_audit` 表（D1 额外包含 `admin_rbac_revision` 并发控制表），并为 `admin_sessions` 新增可空外键 `admin_user_id`（控制台会话保持 `NULL`，员工会话关联 `admin_users.id`）。`admin_users.role_id` 通过 `FOREIGN KEY ... ON DELETE RESTRICT` 引用 `admin_roles.id`。

### 预置角色（`administrator`）处理与维护方式

- **存储方式**：`admin_roles` 中预置一条骨架记录（`id = 'administrator', is_builtin = TRUE`），用于维持 `admin_users.role_id` 外键完整性以及角色列表、成员统计、分配下拉框等查询的统一性；**不在 `admin_role_permissions` 中为 `administrator` 落库任何权限行**。
- **运行时解析**：鉴权（`packages/admin/lib/admin-rbac.ts` 的 `employeePrincipal`）与角色详情（`packages/admin/lib/routes/admin/rbac.ts` 的 `roleView`）识别到 `isSystemAdministrator(role)` 时，直接动态返回 `ALL_ROLE_PERMISSIONS`，且禁止通过 API 修改或删除该角色。
- **缓存机制**。每个存储连接标识在当前进程内最多缓存 5,000 个员工权限快照，按最近访问顺序淘汰，空闲 30 分钟过期。命中会刷新访问时间。角色或员工变更时，本进程清除对应条目。若查询期间缓存版本发生变化，重新读取快照，避免旧权限回填。
- **后续维护**。权限码与兼容别名见 `packages/admin/lib/admin-principal.ts`，接口映射见 `packages/admin/lib/admin-permissions.ts`，页面入口见 `packages/admin/lib/admin-page-permissions.ts`。增加权限无需为内置管理员补写数据库授权记录。

### 并发与会话一致性

- Postgres / MySQL 通过锁住 `admin_roles` 中 `administrator` 行串行化 RBAC 写入；D1 使用 `admin_rbac_revision` 修订号守卫与原子批处理。
- 控制台会话校验用户名与当前 `ADMIN_USERNAME` 一致；员工会话校验账号处于 `active` 且角色存在。停用员工或重置密码时，事务内立即撤销该员工的全部会话。
- 启动阶段仅建立存储连接，不自动改绑员工或修改角色字段；若角色缺失，鉴权解析为空权限。

## 接口错误码

| 场景 | HTTP 状态与错误码 |
| --- | --- |
| 删除仍有员工绑定的角色 | `409 ADMIN_RBAC_ROLE_IN_USE` |
| 创建或更新角色权限时缺少依赖的基础权限 | `400 ADMIN_RBAC_PERMISSION_DEPENDENCY` |
| 登录凭据错误、员工停用或缺少绑定角色 | `401 ADMIN_LOGIN_INVALID_CREDENTIALS` |
| 无权访问或尝试操作超出管理范围的角色/账号 | `403 ADMIN_PERMISSION_DENIED` |
| 员工权限查询失败，或连续三次加载期间权限缓存均失效 | `503 ADMIN_PERMISSION_UNAVAILABLE`，响应禁止缓存 |

`POST /api/auth/login` 校验密码、账号状态与角色绑定，凭据错误和停用状态计入登录限速；签发会话前在事务内复查员工与角色版本。

## 权限清单与依赖

后台权限按功能模块划分，写权限（`*.write`）自动隐含同模块读权限（`*.read`）：

- **只读模块**：仪表盘（`dashboard.read`）、请求日志（`logs.read`）、审计日志（`audit.read`）、模型用量（`analytics.models.read`）、供应商用量（`analytics.providers.read`）、用户用量（`analytics.users.read`）、可靠性（`analytics.reliability.read`）、权限审计（`rbac.audit.read`）。
- **读写模块**：供应商（`providers.*`）、模型（`models.*`）、路由（`routes.*`，写权限同时覆盖调试台与模拟器）、REST 服务（`rest.*`）、MCP 服务（`mcp.*`，覆盖 MCP OAuth 应用与同意页。[检测上游授权要求、发起授权、完成与断开](../architecture/mcp-gateway.md#上游-oauth-20) 限持有 `mcp.write` 的浏览器会话，OAuth 令牌不通过明文接口返回）、用户（`users.*`）、API Keys（`user_keys.*`，读权限返回业务 Key 明文）、管理账号与角色（`rbac.*`）、系统配置（`config.*`，覆盖系统维护模式）、集成密钥（`admin_keys.*`，读权限返回集成密钥明文；按归属人隔离，普通员工与内置 `administrator` 仅可见并管理归属自己的密钥，环境变量超管可查看全部归属与明文并对他人密钥切换状态）。
- **集成密钥归属与运行时收敛**（`0043_admin_api_key_owner.sql`）：`admin_api_keys.owner_admin_user_id` 为 `NULL` 时归属环境变量超管（含存量密钥），非空时归属对应 `admin_users.id`，名称按归属人维度唯一。员工名下密钥每次调用 API 时查库确认归属员工处于 `active`，有效权限取「密钥权限 ∩ 归属员工角色权限」（排除仅限浏览器会话的权限）。角色权限读取上文的缓存，其他进程的缓存不会因本进程的角色变更而清除。
- **仅限浏览器会话**：`rbac.*` 与 `admin_keys.*` 不可授予集成密钥（`api_key` 主体）。

四个含敏感字段的模块各自拥有独立的明文查看权限，与对应模块的写权限相互正交，仅要求先具备该模块的读权限：

| 明文权限 | 所需模块权限 | 保护内容 |
| --- | --- | --- |
| `providers.secrets.read` | `providers.read` | 供应商 API Key |
| `rest.secrets.read` | `rest.read` | REST 服务工具引擎密钥（`*_CATALOG` 凭据字段） |
| `mcp.secrets.read` | `mcp.read` | MCP 服务上游地址与鉴权头 |
| `config.secrets.read` | `config.read` | 告警 Webhook 等敏感系统配置（不含 `*_CATALOG`） |

- `providers` 与 `mcp` 列表/详情接口始终脱敏或剥离敏感字段，明文仅通过 `GET /admin/providers/:id/api-key` 与 `GET /admin/mcp-servers/:id/reveal` 返回（同时要求模块 `*.read` 与对应 `*.secrets.read`，缺少则返回 `403`）。
- `GET /admin/config` 同时返回系统配置和工具目录，明文权限按键所属模块判断。`GET /admin/rest-services` 仅返回 REST 工具配置。写权限允许替换凭据，回传掩码与省略字段的区别见[配置读写约定](../api/admin.md#配置读写约定)。

`GET /api/admin/rbac/permission-catalog` 通过 `implies` 返回隐含权限、通过 `requires` 返回依赖权限，供角色编辑器与接口校验共用。

## 审计标识复制

权限审计列表从 `GET /api/admin/rbac/audit` 读取 `actor_id`、`target_type` 与 `target_id`，有值时提供一键复制到剪贴板，并通过管理后台通知组件反馈结果。
