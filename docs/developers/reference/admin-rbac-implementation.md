# 管理后台员工与角色实现

## 入口与授权

| 入口 | 行为 |
| --- | --- |
| `/gateway/rbac/roles` | 左侧选择角色，右侧管理成员账号和角色权限；「全部账号」支持跨角色搜索和账号管理。两个区域分别按已有许可显示。 |
| `/gateway/rbac/staff` | 旧账号入口，跳转到「角色与账号」的全部账号视图。 |
| `/gateway/rbac/audit` | 按操作类型、结果、操作者、目标和时间范围筛选记录。时间选择器使用业务时区，旧链接中的纯日期仍按 UTC 自然日查询。展开详情可查看字段前后值、增减的许可和原始记录。 |
| `/api/admin/rbac/*` | 从数据库会话鉴别主体，校验访问能力和角色许可。写入时在事务内重新读取员工操作者及目标对象，检查 `expectedVersion` 并记录权限审计。 |
| `/api/admin/me/permissions` | 返回当前会话的有效许可，供侧栏和页面按钮判断。 |

环境超级管理员使用控制台身份。系统管理员角色（`administrator`）使用员工身份，共用控制台的全部后台许可，并支持新许可自动生效。角色与员工写入在事务中重新校验当前授权。角色配置固定，员工可以显式分配到该角色。创建自定义角色时服务端生成 ID；创建员工时传入可分配的 `roleId`。

## 数据和启动兼容

`0039_admin_rbac.sql` 建立员工、角色、角色许可和权限审计表，`admin_users.role_id` 通过外键引用 `admin_roles.id`，常规数据库删除同样受 `ON DELETE RESTRICT` 约束。配置 `DATABASE_URL` 后，Node 自定义入口在监听端口前初始化管理后台存储；Cloudflare D1 在首次使用绑定时初始化。

### 预置角色（`administrator`）处理与维护方式

- **存储方式**：`0039_admin_rbac.sql` 仅在 `admin_roles` 中预置一条骨架记录（`id = 'administrator', is_builtin = TRUE`），用于维持 `admin_users.role_id` 的外键完整性以及角色列表、成员统计、分配下拉框等查询的统一性；**不在 `admin_role_permissions` 中为 `administrator` 落库任何权限行**。
- **运行时解析**：鉴权（`packages/admin/lib/admin-rbac.ts` 的 `employeePrincipal`）与角色详情展示（`packages/admin/lib/routes/admin/rbac.ts` 的 `roleView`）识别到 `isSystemAdministrator(role)` 时，直接动态返回 `ALL_ROLE_PERMISSIONS`，且禁止通过 API 修改或删除该角色。普通自定义角色可由管理员按需授予 `rbac.read` / `rbac.write`（受权限子集约束：子管理员只能管理、分配权限不超过自身权限集的角色与账号，且不能操作 `administrator` 或给自己改派角色）与 `rbac.audit.read`。
- **缓存说明**：员工权限解析在进程内维护 5000 上限 LRU 缓存（空闲 30 分钟过期，变更后本进程立即失效）；若未来横向扩展至多实例部署，跨实例需等待缓存过期或切换为共享版本号。
- **后续维护**：增删或调整后台权限项时，只需修改 `packages/admin/lib/admin-principal.ts`（`ADMIN_PERMISSIONS` / `LEGACY_PERMISSION_ALIASES`）与 `packages/admin/lib/admin-permissions.ts`（路由映射），**不需要为 `administrator` 编写或修改数据库迁移**；若涉及废弃旧权限码，在 `LEGACY_PERMISSION_ALIASES` 登记兼容映射即可保证存量自定义角色与集成密钥平滑过渡。

启动只建立存储连接，不自动修复或改绑存量员工，不更改 `role_id`、`version`、状态或时间字段。遇到缺失角色，读取时返回空许可，等待管理员显式处理。Postgres 和 MySQL 用数据库事务锁串行化管理写入，D1 使用修订号校验和原子批处理。

## 版本切换

从 2.21.0 升级使用有版本记录的增量迁移。`0039_admin_rbac.sql` 新增权限表、索引、预置 `administrator` 骨架记录和可空的 `admin_user_id` 字段，保留旧表的既有列值及会话记录；`0040_request_log_provider_kind.sql` 为请求日志增加 `provider_kind` 可空列。已记录的版本不会重新执行。不清库、不重建存量表，不改写业务数据。集成密钥自动将 2.21.0 已发布、本版调整的许可名改写为新权限码：`oauth.consent` / `oauth.write` 改为 `mcp.write`，`oauth.read` 改为 `mcp.read`，`maintenance.read` / `maintenance.write` 改为 `config.read` / `config.write`，`analytics.read` 展开为 4 项分析只读权限，`config.secrets.read` 与 `mcp.secrets.read` 改为 `providers.secrets.read`。`playground.execute` 不迁移，需要时重新授予 `routes.write`。

旧控制台会话只有在用户名仍与当前 `ADMIN_USERNAME` 一致时才被识别为环境超级管理员；配置不匹配时返回未授权，保留原记录。员工会话每次校验账号状态，再读取当前角色及许可。保留会话不等于保留已撤销的访问权限。管理员显式停用账号或重置密码时仍按业务逻辑撤销会话。

回滚应先在隔离副本验证目标构建与当前结构和时间格式兼容，切换时不执行会话清理或日志格式回退 SQL。不要把本地测试脚本指向已有测试库或线上库；本次兼容调整不执行线上迁移或部署。

升级前后分别核对原有会话、账号、角色、许可、审计、日志和集成密钥的快照；用已有 Cookie 与 Bearer 验证当前授权结果，不为恢复旧权限而改写身份或配置。

请求日志新记录采用 `YYYY-MM-DDTHH:mm:ss.sssZ`，D1 查询在读取表达式中统一旧 UTC 文本、ISO 时间及带偏移时间，用于筛选、排序、汇总、仪表盘和分析，原始记录不变。D1 会话过期判断同样兼容旧时间格式。

若某个隔离库此前执行过旧测试草案中的删除或日志改写，新版迁移不会恢复已删除记录或猜测原始时间文本；需要原始数据时使用升级前备份。已应用的版本号继续保留，不强制重跑。

## 接口反馈

| 场景 | HTTP 状态与错误码 |
| --- | --- |
| 删除仍有员工绑定的角色 | `409 ADMIN_RBAC_ROLE_IN_USE` |
| 创建或更新角色许可时缺少基础项 | `400 ADMIN_RBAC_PERMISSION_DEPENDENCY` |
| 登录账号或密码错误，或员工已停用或缺少绑定角色 | `401 ADMIN_LOGIN_INVALID_CREDENTIALS` |
| 受限员工尝试变更超出管理范围的角色 | `403 ADMIN_PERMISSION_DENIED` |

`POST /api/auth/login` 校验密码及账号状态和角色绑定，凭据错误和停用状态计入登录限速。在签发会话前，事务内重新检查员工和角色。登录页面使用错误码和所选语言渲染提示。

## 许可清单与依赖

每项功能只分只读（`*.read`）和读写（`*.write`）两档，写入隐含读取。仪表盘（`dashboard.read`）、请求日志（`logs.read`）、审计日志（`audit.read`）、4 个分析菜单（`analytics.models.read`、`analytics.providers.read`、`analytics.users.read`、`analytics.reliability.read`）以及权限审计（`rbac.audit.read`）均为只读权限。调试台和模拟器使用 `routes.write`，导入目录分别使用 `providers.read` 与 `models.read`，MCP OAuth 应用管理与同意页统一使用 `mcp.read` / `mcp.write`，系统维护模式统一使用 `config.read` / `config.write`，管理账号与角色使用 `rbac.read` / `rbac.write`。

业务用户的 API Key 随 `user_keys.read` 返回明文，集成密钥（Integration Keys）明文随 `admin_keys.read` 返回，均不再单独拆分可见性许可。需要额外进阶授权才能查看的只有上游凭据一类：

| 特殊权限 | 所需基础权限 | 保护内容 |
| --- | --- | --- |
| `providers.secrets.read` | `providers.read` | 供应商 API Key、MCP 服务的上游地址与鉴权头、系统配置和工具配置中的敏感值 |

没有 `providers.secrets.read` 时，这些值以掩码返回；持有对应页面写权限仍可替换，提交掩码或省略字段会保留原值。

`GET /api/admin/rbac/permission-catalog` 通过 `implies` 返回隐含权限，通过 `requires` 返回依赖。角色编辑器通过各语言的 `rbac.permissionRequirement` 在相关字段下提示最低基础权限，创建与更新接口独立校验。依赖校验适用于员工角色，集成密钥继续使用其既有的许可规则。

## 审计标识复制

审计列表从 `GET /api/admin/rbac/audit` 读取 `actor_id`、`target_type` 和 `target_id`。有值的 `actor_id` 可直接复制。目标账号和角色的 ID 有值时也可复制。按钮把原始标识写入浏览器剪贴板，并使用管理后台的通知组件显示复制结果。
