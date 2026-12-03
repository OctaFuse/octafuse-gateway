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

`0039_admin_rbac.sql` 建立员工、角色、角色许可和权限审计表，`admin_users.role_id` 通过外键引用 `admin_roles.id`，常规数据库删除同样受 `ON DELETE RESTRICT` 约束。配置 `DATABASE_URL` 后，Node 自定义入口在监听端口前初始化管理后台存储。Cloudflare D1 在首次使用绑定时初始化。升级到单一预置管理员需要应用 对应数据库的 `0041_system_administrator.sql`。已有 Administrator 成员保留绑定并取得完整后台权限，停用账号保持停用。旧 Default 和 Super Admin 无成员时清理，有成员时保留绑定和原有权限记录。

同一份迁移也会移除角色状态和旧的 `role_key` 字段。已使用 `ADMIN_RBAC_PRESETS_JSON` 的部署，需在升级前用 `SELECT id, role_key FROM admin_roles WHERE is_builtin = TRUE` 查出原预设对应的数据库 ID，把每项配置的 `role_key` 换成 `id` 并填入查询到的 ID。随新版代码启用新配置。保留的角色继续使用原 ID，成员绑定和授权记录随之保留。

同一迁移会在移除角色状态列前撤销原停用角色成员的会话，将这些成员的账号设为停用，并保留角色绑定。管理员可在管理账号页逐人恢复访问。

启动只建立存储连接，不自动修复或改绑存量员工，不更改 `role_id`、`version`、状态或时间字段。遇到缺失角色，读取时返回空许可，等待管理员显式处理。Postgres 和 MySQL 用数据库事务锁串行化管理写入，D1 使用修订号校验和原子批处理。

## 版本切换

本次测试环境升级使用有版本记录的增量迁移。`0039` 新增权限表、索引和可空的 `admin_user_id` 字段，保留旧表的既有列值及会话记录；`0040` 保留原编号，执行空操作，不撤销员工会话。已记录的版本不会重新执行。不清库、不重建存量表，不自动改写业务数据或集成密钥许可。

旧控制台会话只有在用户名仍与当前 `ADMIN_USERNAME` 一致时才被识别为环境超级管理员；配置不匹配时返回未授权，保留原记录。员工会话每次校验账号状态，再读取当前角色及许可。保留会话不等于保留已撤销的访问权限。管理员显式停用账号或重置密码时仍按业务逻辑撤销会话。

回滚应先在隔离副本验证目标构建与当前结构和时间格式兼容，切换时不执行会话清理或日志格式回退 SQL。不要把本地测试脚本指向已有测试库或线上库；本次兼容调整不执行线上迁移或部署。

升级前后分别核对原有会话、账号、角色、许可、审计、日志和集成密钥的快照；用已有 Cookie 与 Bearer 验证当前授权结果，不为恢复旧权限而改写身份或配置。

D1 的 `0041_system_administrator.sql` 同时为请求日志增加 UTC 时间表达式索引，保留原始时间字段值。新日志采用 `YYYY-MM-DDTHH:mm:ss.sssZ`，查询在读取表达式中统一旧 UTC 文本、ISO 时间及带偏移时间，用于筛选、排序、汇总、仪表盘和分析，原始记录不变。D1 会话过期判断同样兼容旧时间格式。

若某个隔离库此前执行过旧测试草案中的删除或日志改写，新版迁移不会恢复已删除记录或猜测原始时间文本；需要原始数据时使用升级前备份。已应用的版本号继续保留，不强制重跑。

## 接口反馈

| 场景 | HTTP 状态与错误码 |
| --- | --- |
| 删除仍有员工绑定的角色 | `409 ADMIN_RBAC_ROLE_IN_USE` |
| 创建或更新角色许可时缺少基础项 | `400 ADMIN_RBAC_PERMISSION_DEPENDENCY` |
| 登录账号或密码错误，或员工已停用或缺少绑定角色 | `401 ADMIN_LOGIN_INVALID_CREDENTIALS` |
| 受限员工尝试变更超出管理范围的角色 | `403 ADMIN_PERMISSION_DENIED` |

`POST /api/auth/login` 校验密码及账号状态和角色绑定，凭据错误和停用状态计入登录限速。在签发会话前，事务内重新检查员工和角色。登录页面使用错误码和所选语言渲染提示。

## 角色权限依赖

`GET /api/admin/rbac/permission-catalog` 通过 `implies` 返回隐含权限，通过 `requires` 返回依赖。角色编辑器通过各语言的 `rbac.permissionRequirement` 在相关字段下提示最低基础权限，创建与更新接口独立校验。旧角色如曾保存单独的特殊权限，该权限在基础权限配齐后生效。只编辑旧角色的名称时可以保留原有许可配置。

| 特殊权限 | 所需基础权限 |
| --- | --- |
| `user_keys.secrets.read` | `user_keys.read` |
| `providers.secrets.read` | `providers.read` |
| `config.secrets.read` | `config.read` |
| `config.secrets.write` | `config.write` |
| `mcp.secrets.read` | `mcp.read` |
| `admin_keys.secrets.read` | `admin_keys.read` |
| `rbac.assign` | `rbac.staff.read` |

相应的写入权限可以满足读取依赖。`oauth.consent` 是独立许可，可单独配置。依赖校验适用于员工角色，集成密钥继续使用其既有的许可规则。

## 审计标识复制

审计列表从 `GET /api/admin/rbac/audit` 读取 `actor_id`、`target_type` 和 `target_id`。有值的 `actor_id` 可直接复制。目标账号和角色的 ID 有值时也可复制。按钮把原始标识写入浏览器剪贴板，并使用管理后台的通知组件显示复制结果。
