# 角色许可界面设计

在「管理账号」（`/gateway/rbac/roles`）中，创建角色、编辑角色和查看角色许可共用同一套分组矩阵布局，按侧栏菜单分组与顺序排列。

## 菜单与权限映射

一级标题取自侧栏分组，二级标题取自该分组的菜单项，顺序由 `ADMIN_NAV_GROUPS` 决定。共享同一权限的菜单项（如调试台与模拟器共用 `routes.write`）仅在首次出现的菜单项展示一次。

| 一级分组 | 菜单项（按侧栏顺序） | 权限配置 |
| --- | --- | --- |
| 概览（Overview） | 仪表盘（Dashboard） | 只读（`dashboard.read`） |
| 模型（Models） | 供应商（Providers）、模型（Models）、路由（Routes） | 供应商为读写（`providers.*`）+ 进阶权限「读取上游凭据」（`providers.secrets.read`，依赖 `providers.read`）；模型为读写（`models.*`）；路由为读写（`routes.*`，写权限同时解锁调试台与模拟器）。 |
| 工具（Tools） | REST 服务（REST Services）、MCP 服务（MCP Servers） | 分别为读写（`rest.*`、`mcp.*`，MCP 权限覆盖 OAuth 应用与同意页）。 |
| 用户（User） | 用户（Users）、API Keys | 分别为读写（`users.*`、`user_keys.*`，读权限返回用户 API Key 明文）。 |
| 日志（Logs） | 请求日志（Request Logs）、审计日志（Audit Logs） | 均为只读（`logs.read`、`audit.read`）。 |
| 分析（Analytics） | 模型用量、供应商用量、用户用量、可靠性 | 4 项独立只读（`analytics.models.read`、`analytics.providers.read`、`analytics.users.read`、`analytics.reliability.read`）。 |
| 管理（Management） | 管理账号（Admin Accounts）、权限审计（Permission Audit） | 管理账号为读写（`rbac.read` / `rbac.write`），权限审计为独立只读（`rbac.audit.read`）。 |
| 系统（System） | 系统配置（Config）、集成密钥（Integration Keys） | 分别为读写（`config.*` 覆盖维护模式、`admin_keys.*` 读权限返回集成密钥明文）。 |

## 布局与状态

```text
许可   已授权 3 项
[ 搜索权限名称或代码                       ]

模型
  供应商    基础权限                         读写
            进阶权限  读取上游凭据             只读
  ──────────────────────────────────────────
  模型      基础权限                         只读
  ──────────────────────────────────────────
  路由      基础权限                         无权限
```

- 一级标题使用淡蓝灰底（`#f8fafc`）和 13 px 半粗体，二级标题使用侧栏同款线性图标和 14 px 半粗体；每组共用外框，细分隔线标示菜单项边界。
- 基础权限以灰色文字标注，进阶权限以琥珀色标签（`#92400e` / `#fffbeb`）缩进排在对应基础权限下方。
- 查看态右侧展示状态徽章，编辑/创建态同位置展示原生下拉选择框（至少 44 px 高）。无权限、只读、读写分别以灰、蓝、红标识并保留文字。
- 搜索同时匹配一级分组名、二级菜单名、权限标签与权限代码；授权计数按有效权限代码去重。
- 选中 `providers.secrets.read` 时自动补齐 `providers.read` 并在下方展示依赖提示；撤销 `providers.read` 时自动撤销 `providers.secrets.read`。操作者未持有的权限选项在编辑态禁用。
