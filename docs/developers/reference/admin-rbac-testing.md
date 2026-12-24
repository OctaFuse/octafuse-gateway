# 管理后台员工与角色测试

## 自动化测试

在仓库根目录执行：

```bash
npm run typecheck:admin
npx tsx --test packages/core/src/db/d1-upgrade-compat.test.ts
npx tsx --tsconfig packages/admin/tsconfig.json --test \
  packages/admin/lib/routes/admin/config.test.ts \
  packages/admin/lib/services/admin/admin-access-control.test.ts \
  packages/admin/lib/services/admin/admin-rbac-management.test.ts \
  packages/admin/lib/admin-nav.test.ts \
  packages/admin/app/api/auth/login/route.test.ts
```

- `app/api/auth/login/route.test.ts`：凭据错误码、停用员工校验、失败锁定、并发凭证变更与请求体异常。
- [配置路由测试](../../../packages/admin/lib/routes/admin/config.test.ts)使用内存 SQLite 和 D1 迁移，注入已认证的员工身份，验证权限加载与恢复、跨模块脱敏、掩码回写、批量校验和维护冻结。登录与浏览器同源校验另测。
- `lib/services/admin/admin-access-control.test.ts`：读写隐含关系、权限矩阵、脱敏与明文凭据边界、分页过滤与拒绝审计。
- `lib/services/admin/admin-rbac-management.test.ts`：`administrator` 全权与不可变更保护、自定义子管理员权限子集约束、乐观锁冲突与权限缓存淘汰。
- `lib/admin-nav.test.ts`：侧栏分组映射以及 `rbac.read` 与 `rbac.audit.read` 的页面隔离。

## 浏览器验收

准备已执行 `0039_admin_rbac.sql` 的开发数据库，以控制台超管登录 `http://localhost:8789`，建立测试角色与员工账号进行核对：

| 场景 | 操作与预期 |
| --- | --- |
| 创建员工 | 在「管理账号」点击创建账号，必须选择角色，保存后绑定所选角色。 |
| 更换角色 | 在账号操作栏点击「更换角色」，下拉框预选当前角色并列出可指定的角色，保存后生效。 |
| 删除绑定中的角色 | 角色下仍有员工（含停用员工）时点击删除，提示先解除绑定；全部改绑后可删除。 |
| 权限矩阵与依赖 | 创建/编辑角色时权限按侧栏顺序展示（含 4 项独立分析只读权限、管理账号与权限审计），采用分段按钮组（`无权限 / 只读 / 读写` 或 `无权限 / 只读`）及分组快捷操作（快捷操作不自动开启明文查看）。供应商、REST 服务、MCP 服务与系统配置在基础权限为「无权限」时不展开明文开关条；选为「只读」或「读写」后下方展开从属滑动开关，切回「无权限」自动关闭并收起；仅授予某模块的明文查看权限而未授予其 `*.read` 时，直接提交接口返回 `400 ADMIN_RBAC_PERMISSION_DEPENDENCY`。 |
| 复制审计标识 | 在「权限审计」展开一条记录，分别点击操作者 ID 和目标 ID 旁的复制按钮，粘贴到筛选框确认一致并出现提示。 |
| 停用员工与重置密码 | 员工登录后由管理员停用或重置密码，旧会话立即失效；停用状态登录无论密码对错均返回 `401` 通用凭据错误。 |
| 多语言登录 | 切换简中、英语、日语、韩语，验证停用账号、未知用户名与错误密码均返回统一凭据错误提示。 |
| 子管理员与权限审计隔离 | 预置 `administrator` 与超管可管理全部角色与员工（不可改删 `administrator` 自身）。自定义角色授予 `rbac.write` 后，仅能管理/分配权限不超过自身的非内置角色，尝试越权授权、给自己换角或操作 `administrator` 返回 `403`。未授予 `rbac.audit.read` 时访问 `/gateway/rbac/audit` 返回 `403`。 |

## 升级兼容验收

使用升级前数据的隔离副本执行未应用的迁移后核对：

1. `0039_admin_rbac.sql` 仅新增权限表、索引与可空 `admin_sessions.admin_user_id`，既有表数据与控制台会话保持不变；重复执行迁移跳过已应用版本。
2. 启动管理后台后，既有员工的角色绑定、状态、版本与时间字段不被自动改写；缺失角色解析为空权限；控制台会话仅在用户名匹配 `ADMIN_USERNAME` 时有效。
3. 停用员工或重置密码仍按业务规则撤销会话；角色权限变更后，既有员工 Cookie 立即按最新权限鉴权。
