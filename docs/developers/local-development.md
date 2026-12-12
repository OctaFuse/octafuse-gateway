# 本地开发与测试：Octafuse

本文说明如何在本地组合 **Proxy Worker**、**Admin（OpenNext）** 与 **D1**，以及可选 **Node + Postgres** 或 **Node + MySQL**。整体「运行时 × 数据库」矩阵见 **[architecture/runtime-data.md](./architecture/runtime-data.md)**（canonical）。

**Cloudflare 本地开发 vs 远程部署**：本文件 §1–2 为**本机 D1**（不上线）。远程 dev 演示、生产 Git 部署见 **[cloudflare.md](../operators/deployment/cloudflare.md)**；实例 env 约定见 [cloudflare-worker/README.md](../../cloudflare-worker/README.md)。

## 拓扑模式（摘要）

本地命令与 [runtime-data.md](./architecture/runtime-data.md) 部署模式一一对应：

| 模式 | 本地命令要点 |
|------|----------------|
| Cloudflare 全托管（默认） | `dev:proxy` + `dev:admin` + D1 |
| Hybrid | `dev:proxy:node`（Postgres）+ `dev:admin`（D1） |
| Full self-hosted PG / MySQL | `dev:proxy:node` + `dev:admin:node`（同一 `DATABASE_URL`；MySQL 须 `DATABASE_DRIVER=mysql`） |

> 当前仓库默认开发路径仍是 Cloudflare + D1。

## 0. 环境变量模板

复制仓库根 [`.env.example`](../../.env.example) → **`.env`**，按注释取消注释所需段落；可选新建 **`.env.local`** 覆盖本机值（模板见该文件顶部「Optional local override」段落）。Node + Postgres：`DATABASE_URL` 必填；**`DATABASE_DRIVER`** 由 **`@octafuse/core`** 解析，**`dev:proxy:node`** 与 **`dev:admin:node`** 规则一致（可省略，默认 `postgres`）。Admin Node 另需 **`ADMIN_USERNAME` / `ADMIN_PASSWORD`**。

## 1. 默认：Proxy + 本地 D1

仓库根目录：

- **持久化**：`./.wrangler/state`（与根脚本中 `--persist-to` 保持一致）。
- **D1 逻辑库名**：默认 `octafuse-gateway`（`npm install` / `postinstall` 会通过 `gen:wrangler` 生成 `packages/proxy/wrangler.jsonc`；模板见 `wrangler.base.jsonc`）。

```bash
npm install
npm run db:migrate
npm run dev:proxy    # http://127.0.0.1:8787
```

管理类 HTTP **不在**该端口上；需要管理 API 或 UI 时使用下文第 2 节 Admin。

用户推理接口的 `Authorization: Bearer` 使用库内 `sk-…`；管理 API 使用后台创建的具名 `sk-admin-…` Key。历史 `system_config.MASTER_KEY` 会迁移为 `legacy-master` 兼容 Key，随后从 `system_config` 删除。

### ⚠️ 本地 D1 与 `database_id`（远程 deploy 后必读）

`db:migrate`、`dev:proxy`、`dev:admin` **共用同一 persist 目录**（`./.wrangler/state`），但 Wrangler 还会按生成后的 `wrangler.jsonc` 是否包含 **`database_id`**，在 persist 目录下选择**不同的本地 SQLite 文件**：

| `wrangler.jsonc` | 本地 D1 标识（wrangler 日志） | 典型场景 |
|------------------|-------------------------------|----------|
| **无** `database_id` | `octafuse-gateway (DB)` | 纯本地开发；`npm run db:migrate` 迁移的是这套 |
| **有** `database_id` | `octafuse-gateway (<UUID>)` | 执行过 `deploy:*` / `db:migrate:remote`（带 `cloudflare-worker/*.env`）之后 |

因此会出现：**迁移已成功，但 dev 里看不到数据**（或 provider 数量对不上）——不是路径错了，而是 **migrate 与 dev 读到了两套本地 D1**。

**常见触发**：在本机跑完

```bash
npm run deploy:cloudflare -- <instance> --migrate   # 或任意 dotenv + deploy:proxy / db:migrate:remote
```

之后未切回本地配置，直接 `npm run dev:proxy` / `dev:admin`。远程 deploy 会通过 `gen:wrangler --remote` 把 **`D1_DATABASE_ID` 写入** gitignore 的 `packages/proxy/wrangler.jsonc`、`packages/admin/wrangler.jsonc`、`packages/core/wrangler.d1.jsonc`。

**切回本地开发（方案 A）**——在仓库根、且 shell **未** export `D1_DATABASE_ID` 时：

```bash
npm run gen:wrangler    # 重新生成本地 wrangler（无 database_id）
npm run db:migrate      # 可选：确保 (DB) 这套迁移最新；内部也会先 gen:wrangler
# 停掉旧 dev 进程后重启
npm run dev:proxy
npm run dev:admin
```

**自检**（有输出则说明 dev 会连 `(UUID)` 那套，而不是 `db:migrate` 默认那套）：

```bash
grep database_id packages/proxy/wrangler.jsonc || echo "OK: 本地 D1 (DB)"
```

**注意**：若根 `.env.local` 配置了 `DATABASE_URL`，`dev:proxy:node` / `dev:admin:node` 走 **Postgres**，与 `db:migrate`（D1）不是同一库；见下文 §5。

### Wrangler 与环境变量文件

- 若存在根目录 **`.dev.vars`**，Wrangler 会优先于 `.env` / `.env.local`。
- 无 `.dev.vars` 时，Wrangler 可从 **`.env` / `.env.local`** 加载变量（取决于当前 Wrangler 版本与 `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV`）。

## 2. Admin（含 D1 的管理 API）

推荐在本地用 **OpenNext preview**（与生产一致、带 D1）：

```bash
npm run dev:admin
# 等价于在 packages/admin 执行：ensure-dev-vars → build:cf → preview，:8789，--persist-to ../../.wrangler/state
```

| 项 | 本地默认 |
|----|----------|
| 控制台登录 | `admin` / `admin` |
| 凭据文件 | `packages/admin/.dev.vars`（gitignore；缺失时 `scripts/ensure-dev-vars.mjs` 自动生成） |
| 管理 API Bearer | D1 `admin_api_keys` 中的具名 Key（本地可登录后台创建） |

可编辑 `.dev.vars` 改本地密码；**不要**把该文件提交到 Git。上云请用 Worker Secret，勿沿用本地默认。

仅改 UI、不需要 D1 时：

```bash
cd packages/admin
npm run dev    # :3000，/api/admin/* 会因无 DB 返回 500
```

## 3. 多套本地 D1：换 `--persist-to` 目录

与 §1 中 **`database_id` 分裂**不同：这里是**故意**用另一个 persist 目录隔离数据。换目录即换一套本地 SQLite；迁移与 dev 必须使用**相同**的 `--persist-to`。

示例（在根目录手动调用 wrangler，路径自定）：

```bash
npm run db:migrate   # 内部：gen:wrangler + wrangler d1 migrations apply --local
# 或手动（须与 npm run db:migrate 使用相同 persist 路径）：
# npm run gen:wrangler && node scripts/deploy/wrangler-d1-cli.mjs migrations apply --local --persist-to ./.wrangler/state-alt
npx wrangler dev --config packages/proxy/wrangler.jsonc --port 8787 --persist-to ./.wrangler/state-alt
```

## 4. 远程 D1

```bash
# 远程须 D1_DATABASE_ID（cloudflare-worker/*.env 或环境变量）
npx dotenv -e ./cloudflare-worker/<name>.env -- npm run db:migrate:remote
```

仅在有明确变更窗口时执行；查询优先只读 SQL，避免误写生产数据。

## 5. 可选：Node + Postgres（Proxy）

Cloudflare Worker **只连 D1**。Postgres 路径使用 **`packages/proxy`** 内 Node 入口（与 Worker 共用 `createProxyApp`，**不包含 `/admin`**）。

**推荐（在仓库根维护一份 `.env`）**：

```bash
cp .env.example .env   # 取消注释 DATABASE_URL；DATABASE_DRIVER 可省略（默认 postgres）
npm run db:migrate:pg   # 首次迁移（种子键由 `0002_seed.sql` 写入）
npm run dev:proxy:node   # 等价于先 dotenv 加载根 .env，再执行 proxy 的 dev:node
```

Node Proxy 同样暴露 `GET /dashscope/api-ws/v1/inference` 与 `GET /dashscope/api-ws/v1/realtime?model=` 两个 WebSocket 入口（旧别名 `/v1/dashscope/realtime` 暂留）。浏览器无法自定义 `Authorization` 时，可通过 `Sec-WebSocket-Protocol` 传递网关 API Key（`octafuse-api-key.<sk>`），与 Cloudflare 代理服务入口使用同一协议。Node 客户端应优先使用 `Authorization: Bearer`。

握手完成后立刻发送 `run-task` 是安全的：Node 运行时会在会话开始监听前 `pause()` 底层读，避免无监听器时丢掉首帧。inference 入口升级后才读取 `run-task` 的 `payload.model` 选路由，失败以 `task-failed` 事件回报。关闭套接字时请尽量显式传入 `1000`；不带状态码（对端看到 `1005`）也会被规范化后记账，但显式码更稳妥。细节见 [DashScope 音频架构](./architecture/dashscope-audio.md)。

**或**在 **`packages/proxy`** 目录放置 `.env`（可复制 [`packages/proxy/.env.example`](../../packages/proxy/.env.example)），然后：

```bash
cd packages/proxy
npm run dev:node
```

Postgres schema 迁移：SQL 位于 **`packages/core/migrations-postgres/`**（与 D1 的 `packages/core/migrations-d1/` 并列），在仓库根执行 **`npm run db:migrate:pg`**（实现为 **`packages/core/src/migrate/cli.ts`** → `migrate/postgres.ts`）。

### 5.1 Full self-hosted PG：Admin 走 Node + Postgres

当你需要验证 **Proxy + Admin 全栈都走 PG**（不依赖 D1）时，在第二个终端启动 Admin（推荐根 `.env` 已配置 `DATABASE_URL` 与 `ADMIN_*`）：

```bash
npm run dev:admin:node   # 等价：dotenv 加载根 .env 后执行 packages/admin 的 dev:node（:8789）
```

或在本包：`cd packages/admin && npm run dev:node`（需本目录 `.env` 或 `ln -s ../../.env .env`）。

`dev:admin:node` 使用自定义 HTTP 入口：普通页面仍由 Next 处理，调试台实时 WebSocket（`/api/admin/playground/realtime`）在 Upgrade 时旁路，用 `ws` 连上游。热更新的 Upgrade 会转交 Next。Docker 镜像入口是同一套逻辑的编译产物 `packages/admin/node-server.mjs`。

随后可用具名 Admin API Key（至少 `config.read`）直连验证：

```bash
curl -sS http://127.0.0.1:8789/api/admin/config \
	-H 'Authorization: Bearer <ADMIN_API_KEY>'
```

## 6. Docker 本地样例

Compose 命令、预构建镜像、端口映射与 migrate profile 见 **[docker.md](../operators/deployment/docker.md)** §4–§5（`docker/compose/node-pg.yml` / `node-mysql.yml`）。

本机不用 Docker 时，Full self-hosted PG 双进程见上文 §5 与 [docker.md](../operators/deployment/docker.md) §6。

## 7. 与外部集成方联调

- **用户推理**：`GATEWAY_URL=http://127.0.0.1:8787`（Proxy）。
- **管理 API**：`GATEWAY_MASTER_URL=http://127.0.0.1:8789`（或你本地 Admin preview 的 origin），路径 **`/api/admin/...`**；`GATEWAY_MASTER_KEY` 可保存后台创建的具名 Admin API Key。

## 8. 目录模板与单测

供应商和模型导入模板在并列仓库 `octafuse-website` 的 `catalog/`。计费、导入和生图文档测试直接读取这份模板。把官网仓库克隆到 Gateway 仓库的上一级；目录不在该位置时，设置 `OCTAFUSE_WEBSITE_ROOT` 指向官网仓库根目录。

在仓库根目录运行 `npm run test:unit`，或用 `npm run test:unit -w @octafuse/proxy` 单独验证一个包。Node.js 22 按包内源码目录查找 `*.test.ts`，新增用例放在被测模块附近即可。Core、Proxy 和 Tool Engines 从 `src/` 查找，Admin 从 `app/`、`components/`、`lib/` 和 `runtime/` 查找。新增源码根目录时同步检查对应包的测试命令。依赖在线服务或真实凭据的冒烟脚本单独运行。

## 9. 冒烟脚本

`scripts/smoke/` 下为 **HTTP 核心链路**冒烟（`npm run test:gateway:node-smoke` / `test:gateway:postgres-smoke`，需已启动 Node **代理服务** / **管理后台**）、**`@octafuse/core`** 关键写路径 mock 单测（`npx tsx --test scripts/smoke/test-critical-write-paths.ts`），以及可选的 DashScope 实时 ASR 手工冒烟（`npx tsx scripts/smoke/test-dashscope-realtime-asr.ts`，需真实供应商 Key 与裸 PCM）。说明见 [scripts/smoke/README.md](../../scripts/smoke/README.md)。协议级手工回归请用 curl 或自有客户端，不再随仓附带官方 SDK 示例脚本。

---

**相关文档**：[Cloudflare 部署](../operators/deployment/cloudflare.md) · [API 总览](./api/README.md)
