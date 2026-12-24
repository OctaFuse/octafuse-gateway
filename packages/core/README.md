# `@octafuse/core`

共享库：**D1 / Postgres / MySQL** 仓储、类型、迁移 CLI（`octafuse-migrate`）、关键写路径与领域服务。被 **`@octafuse/proxy`** 与 **`@octafuse/admin`** 引用；无独立 HTTP 入口。

- **D1**：`migrations-d1/` + 根目录 `npm run db:migrate`（本地）或加载目标实例配置后运行 `npm run db:migrate:remote`（`wrangler.d1.jsonc`）
- **Postgres**：`migrations-postgres/` + **`npm run db:migrate:pg`**
- **MySQL**：`migrations-mysql/` + **`npm run db:migrate:mysql`**

升级前按当前版本和目标标签核对[迁移顺序和兼容要求](../../docs/operators/README.md#迁移与切换)。

架构与运行时矩阵：[docs/README.md](../../docs/README.md) · [runtime-data.md](../../docs/developers/architecture/runtime-data.md) · [route-topology.md](../../docs/developers/architecture/route-topology.md)
