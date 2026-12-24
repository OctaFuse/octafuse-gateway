# 0043：集成密钥按管理员归属隔离

三库脚本：`packages/core/migrations-{d1,postgres,mysql}/0043_admin_api_key_owner.sql`。

## 变更

- `admin_api_keys` 新增可空外键列 `owner_admin_user_id`（引用 `admin_users(id)`）与归属索引 `idx_admin_api_keys_owner`。
  - `NULL` 表示归属环境变量配置的超级管理员（`ADMIN_USERNAME`）；**存量集成密钥默认保持 `NULL`**，升级后仍可正常调用，且不受后续修改 `ADMIN_USERNAME` 影响；员工以前创建的密钥本人不再可见，停用该员工也不会让它们失效。
  - 非空表示归属对应管理后台员工账号（`admin_users.id`）。
- 移除 `admin_api_keys.name` 的全局唯一约束，改为**按归属人维度唯一**（不同管理员可创建同名集成密钥，同一归属人下名称不可重复）：
  - Postgres / D1：拆分为 `idx_admin_api_keys_owner_name_console`（`owner_admin_user_id IS NULL`）与 `idx_admin_api_keys_owner_name_employee`（`owner_admin_user_id IS NOT NULL`）两个部分唯一索引；因 SQLite 不支持删除列级 `UNIQUE`，D1 迁移会重建 `admin_api_keys` 表并完整保留原数据。
  - MySQL：新增生成列 `owner_scope = COALESCE(owner_admin_user_id, '')` 并建立联合唯一索引 `idx_admin_api_keys_owner_name(owner_scope, name)`。
- 配套的 Admin 版本开启归属隔离与运行时权限收敛：普通员工与内置 `administrator` 仅可见并管理自己的集成密钥；环境变量超管可查看全部密钥（含归属与明文）并对他人密钥切换状态；员工名下密钥调用接口时校验归属员工处于 `active`，且权限受其角色约束。

## 步骤

1. 备份目标库。
2. 先对目标库执行对应 `0043_admin_api_key_owner.sql`（或官方 migrate 命令：`npm run db:migrate` / `npm run db:migrate:pg` / `npm run db:migrate:mysql`），再部署包含该变更的 Admin 服务。
3. 确认前置迁移 `0039_admin_rbac.sql` 已应用（`owner_admin_user_id` 外键依赖 `admin_users` 表）。

## 回滚

旧版本 Admin 不校验归属人。回退后，已停用员工名下仍为启用状态的密钥会恢复可用，按角色收敛掉的权限会恢复，有密钥读取权限的员工也会重新看到全部密钥。

1. 回退前，用环境变量超管账号吊销员工名下的密钥。
2. 回退 Admin 服务到旧版本。旧版本可以直接忽略新列。
3. 如需移除归属列与新索引并恢复 `name` 全局唯一约束，先重命名不同归属人之间的同名密钥；也可以按备份还原。
