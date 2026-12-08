# 角色许可界面设计

在角色与账号（Roles and accounts）中，创建角色（Create role）、编辑角色（Edit role）和查看许可（Permissions）共用一份布局。管理员可以按日常使用的菜单名称和顺序定位权限。

## 菜单与权限

一级标题取自侧栏分组，二级标题取自该分组的菜单项。每个菜单项独占一行，条目顺序由 `ADMIN_NAV_GROUPS` 提供。

| 一级菜单 | 二级菜单（按侧栏顺序） | 权限归属 |
| --- | --- | --- |
| 概览（Overview） | 仪表盘（Dashboard） | 只读（`dashboard.read`）。 |
| 模型（Models） | 供应商（Providers）、模型（Models）、路由（Routes） | 供应商为读写（`providers.read` / `providers.write`），并包含进阶权限「读取上游凭据」（`providers.secrets.read`，依赖 `providers.read`）；模型为读写（`models.read` / `models.write`）；路由为读写（`routes.read` / `routes.write`，写权限同时解锁侧栏「测试」分组下的调试台与模拟器）。导入目录随 `providers.read` / `models.read` 开放，不再拆分独立权限。 |
| 工具（Tools） | REST 服务（REST Services）、MCP 服务（MCP Servers） | 分别为读写（`rest.read` / `rest.write`、`mcp.read` / `mcp.write`）；MCP OAuth 应用管理与同意页统一归入 `mcp.read` / `mcp.write`，上游鉴权头明文统一受 `providers.secrets.read` 保护。 |
| 用户（User） | 用户（Users）、API Keys | 分别为读写（`users.read` / `users.write`、`user_keys.read` / `user_keys.write`）；用户 API Key 明文随 `user_keys.read` 返回。 |
| 日志（Logs） | 请求日志（Request Logs）、审计日志（Audit Logs） | 均为只读（`logs.read`、`audit.read`）。 |
| 分析（Analytics） | 模型用量（Model Usage）、供应商用量（Provider Usage）、用户用量（User Usage）、可靠性（Reliability） | 4 项均为独立只读权限（`analytics.models.read`、`analytics.providers.read`、`analytics.users.read`、`analytics.reliability.read`），与侧栏 1:1 对齐。 |
| 管理（Management） | 管理账号（Admin Accounts）、权限审计（Permission Audit） | 管理账号为读写（`rbac.read` / `rbac.write`），权限审计为独立只读（`rbac.audit.read`）。拥有 `rbac.write` 的自定义角色可按权限子集约束管理子角色与账号。 |
| 系统（System） | 系统配置（Config）、集成密钥（Integration Keys） | 分别为读写（`config.read` / `config.write`、`admin_keys.read` / `admin_keys.write`）；系统维护模式归入 `config.read` / `config.write`，集成密钥明文随 `admin_keys.read` 返回，敏感配置明文受 `providers.secrets.read` 保护。 |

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

- 一级标题使用淡蓝灰底和 13 px 半粗体，二级标题使用侧栏同款线性图标和 14 px 半粗体。每组共用一条外框，细分隔线标示菜单项边界。
- 沿用管理后台现有字体和白色内容面。使用 `#0f172a` 主文字、`#475569` 次文字、`#e2e8f0` 分隔线和 `#f8fafc` 分组底色。基础权限用灰色文字标注，进阶权限用琥珀色 `#92400e` 文字与 `#fffbeb` 底色标注。状态通过「无权限」「只读」「读写」文字表达。
- 查看时把状态排到右侧。创建和编辑时，同位置显示同宽、至少 44 px 高的原生选择框。三个场景均使用灰色表示无权限、蓝色表示只读、红色表示读写，并保留状态文字。选择框统一使用圆角、边框和下拉箭头，键盘聚焦时显示轮廓。窄容器可把选择框或状态换到同一菜单项的下一行。进阶权限缩进排在对应功能下。
- 搜索匹配一级名称、二级名称、权限名称和代码。命中后保留整个菜单项及其一级标题。共享同一权限的菜单项（如调试台和模拟器共用 `routes.write`）只在首次出现的菜单项展示一次，授权数按有效权限代码去重。
- 选中有依赖的进阶权限（`providers.secrets.read`）时，在对应选择框下方提示最低权限（「此权限要求将基础权限至少设为『只读』」），且自动补齐基础权限；撤销基础权限时自动取消失去依赖的进阶权限。已有受限角色的许可按操作者自身持有的权限范围启用/禁用选项。

## 验收

1. 创建、编辑、查看的一级标题与侧栏顺序一致，「模型」下的供应商、模型和路由、「分析」下的 4 个报表以及「管理」下的管理账号与权限审计分别独占一行。
2. 基础和进阶标注在三个场景均可辨认，窄屏和创建弹窗内的长标签可换行。
3. 按权限代码搜索能定位进阶权限和各只读分析/审计权限。
4. 查看页可读出现有授权。编辑时可通过键盘选择权限，权限依赖提示关联到相应选择框。
