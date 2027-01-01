# 本地开发与测试：Octafuse

开发和测试使用 Node.js 24.x。持续集成和 nvm 从仓库根目录的 [`.nvmrc`](../../.nvmrc) 读取版本。首次使用时，在仓库根目录执行以下命令。已安装对应版本且未使用 nvm 时，直接执行 `npm ci`。

```bash
nvm install
npm ci
```

安装完成后，`postinstall` 调用 `gen:wrangler` 生成 Wrangler 配置。下文命令默认在仓库根目录执行。

## 拓扑模式（摘要）

部署模式见[运行时与存储](./architecture/runtime-data.md)，远程部署见 [Cloudflare 部署指南](../operators/deployment/cloudflare.md)。

| 模式 | 本地命令要点 |
|------|----------------|
| Cloudflare 全托管（默认） | `dev:proxy` + `dev:admin` + D1 |
| Hybrid | `dev:proxy:node`（Postgres）+ `dev:admin`（D1） |
| Full self-hosted PG / MySQL | `dev:proxy:node` + `dev:admin:node`（同一 `DATABASE_URL`；MySQL 须 `DATABASE_DRIVER=mysql`） |

## 0. 环境变量模板

本地 D1 使用 Wrangler 配置。使用 Node.js 连接 SQL 数据库时，从 [`.env.example`](../../.env.example) 创建根目录的 `.env`，填写 `DATABASE_URL`。代理服务和管理后台共用同一数据库。`DATABASE_DRIVER` 默认使用 `postgres`，连接 MySQL 时填 `mysql`。管理后台还需要 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD`。本机覆盖项可放入 `.env.local`。

## 1. 默认：Proxy + 本地 D1

本地 D1 的默认逻辑库名为 `octafuse-gateway`。迁移、代理服务和管理后台共用仓库根目录的 `.wrangler/state`。

```bash
npm run db:migrate
npm run dev:proxy
```

代理服务地址为 `http://127.0.0.1:8787`。管理页面与管理 API 由第 2 节的管理后台提供。

用户推理接口的 `Authorization: Bearer` 使用库内 `sk-…`；管理 API 使用后台创建的具名 `sk-admin-…` Key。历史 `system_config.MASTER_KEY` 会迁移为 `legacy-master` 兼容 Key，随后从 `system_config` 删除。

### 远程部署后切回本地 D1

Wrangler 按 `database_id` 选择本地 SQLite 文件。带 `D1_DATABASE_ID` 生成的配置和省略该变量生成的配置，即使使用同一持久化目录，也会读取不同的数据。远程部署或远程迁移后，先停止本地开发进程，在未设置 `D1_DATABASE_ID` 的终端重新生成配置。

```bash
npm run gen:wrangler
```

需要补齐本地迁移时，直接运行 `npm run db:migrate`，该命令会先生成配置。随后在两个终端分别启动 `npm run dev:proxy` 和 `npm run dev:admin`。

### Wrangler 与环境变量文件

- 若存在根目录 **`.dev.vars`**，Wrangler 会优先于 `.env` / `.env.local`。
- 无 `.dev.vars` 时，Wrangler 可从 **`.env` / `.env.local`** 加载变量（取决于当前 Wrangler 版本与 `CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV`）。

## 2. Admin（含 D1 的管理 API）

在另一个终端启动管理后台的 OpenNext 预览，访问 `http://127.0.0.1:8789`。

```bash
npm run dev:admin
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

要单独建立一套本地 D1 数据，迁移和开发服务必须使用同一持久化目录。以下命令将迁移和代理服务都指向仓库根目录下的 `.wrangler/state-alt`。

```bash
npm run gen:wrangler
node scripts/deploy/wrangler-d1-cli.mjs migrations apply --local --persist-to ./.wrangler/state-alt
npx wrangler dev --config packages/proxy/wrangler.jsonc --port 8787 --persist-to ./.wrangler/state-alt
```

需要在管理后台查看这套数据时，在另一个终端启动预览。

```bash
cd packages/admin
node scripts/ensure-dev-vars.mjs
npm run build:cf
npx wrangler dev worker.ts --port 8789 --persist-to ../../.wrangler/state-alt
```

## 4. 远程 D1

```bash
# 远程须 D1_DATABASE_ID（cloudflare-worker/*.env 或环境变量）
npx dotenv -e ./cloudflare-worker/<name>.env -- npm run db:migrate:remote
```

仅在有明确变更窗口时执行；查询优先只读 SQL，避免误写生产数据。

## 5. 可选：Node + Postgres（Proxy）

Cloudflare Worker **只连 D1**。Postgres 路径使用 **`packages/proxy`** 内 Node 入口（与 Worker 共用 `createProxyApp`，**不包含 `/admin`**）。

按第 0 节配置网关数据库连接。首次启动或有待执行迁移时，先运行迁移命令。

```bash
npm run db:migrate:pg
npm run dev:proxy:node
```

代理服务默认地址为 `http://127.0.0.1:8787`，可通过 `GET /health` 检查服务状态。

Node Proxy 同样暴露 `GET /dashscope/api-ws/v1/inference` 与 `GET /dashscope/api-ws/v1/realtime?model=` 两个 WebSocket 入口（旧别名 `/v1/dashscope/realtime` 暂留）。浏览器无法自定义 `Authorization` 时，可通过 `Sec-WebSocket-Protocol` 传递网关 API Key（`octafuse-api-key.<sk>`），与 Cloudflare 代理服务入口使用同一协议。Node 客户端应优先使用 `Authorization: Bearer`。

握手完成后立刻发送 `run-task` 是安全的：Node 运行时会在会话开始监听前 `pause()` 底层读，避免无监听器时丢掉首帧。inference 入口升级后才读取 `run-task` 的 `payload.model` 选路由，失败以 `task-failed` 事件回报。关闭套接字时请尽量显式传入 `1000`；不带状态码（对端看到 `1005`）也会被规范化后记账，但显式码更稳妥。细节见 [DashScope 音频架构](./architecture/dashscope-audio.md)。

**或**在 **`packages/proxy`** 目录放置 `.env`（可复制 [`packages/proxy/.env.example`](../../packages/proxy/.env.example)），然后：

```bash
cd packages/proxy
npm run dev:node
```

Postgres schema 迁移：SQL 位于 **`packages/core/migrations-postgres/`**（与 D1 的 `packages/core/migrations-d1/` 并列），在仓库根执行 **`npm run db:migrate:pg`**（实现为 **`packages/core/src/migrate/cli.ts`** → `migrate/postgres.ts`）。

### 5.1 Full self-hosted PG：Admin 走 Node + Postgres

在第二个终端启动管理后台，使用与代理服务相同的数据库配置。

```bash
npm run dev:admin:node
```

打开 [127.0.0.1:8789/dashboard](http://127.0.0.1:8789/dashboard) 或 [localhost:8789/dashboard](http://localhost:8789/dashboard)。两种地址均支持 Next.js 开发热更新。修改 [Next.js 配置](../../packages/admin/next.config.mjs) 后，重启管理后台开发进程。

[管理后台的 Node.js 入口](../../packages/admin/runtime/node-server.ts) 将页面请求和热更新连接交给 Next.js。调试台（Playground）的实时 WebSocket 请求由自定义入口在 `/api/admin/playground/realtime` 单独处理。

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

供应商、模型、供应商模型映射、厂商字典与远程 MCP 导入模板统一维护在本仓库 `catalog/`，合入 `develop` 后由 `.github/workflows/sync-catalog.yml` 自动同步至 `octafuse-website/catalog/` 静态发布（`.github/workflows/release.yml` 已忽略 `catalog/**`，仅改目录不触发 Gateway 发版）。改动模板或导入规则后，运行 `npm run check:catalog` 核对全量目录契约与适配器兼容性；如需同时核对本地并列 `../octafuse-website/catalog/`（可通过 `OCTAFUSE_WEBSITE_ROOT` 指定路径），运行 `npm run check:catalog -- --check-website-sync`。`npm run test:unit` 和 `npm run test:docs` 均可独立运行。

`npm run test:unit` 依次运行部署脚本、文档、数据库脚本和关键写入路径测试，再运行四个工作区的单测。单独测试代理服务可执行 `npm run test:unit -w @octafuse/proxy`。

各工作区的 `package.json` 通过 `test:unit` 脚本指定 `*.test.ts` 的范围。Core、Proxy 和 Tool Engines 搜索 `src/`，Admin 搜索 `app/`、`components/`、`lib/` 和 `runtime/`。新增源码根目录时同步更新对应脚本。

### 更新 README 的网关动图

登录页的网关图、示例账单或翻译变动后，在装有 Chrome 的开发机上用 `npm run dev:admin:node` 启动 Admin（localhost:8789），再在仓库根目录另开终端运行 `npm run docs:gateway-flow`。脚本只读取登录页演示，按一轮示例调用生成 `docs/assets/brand/gateway-flow-{zh,en,ja,ko}.svg`。脚本逐笔核对累计用量和三账本金额，动图在最后一笔结算后淡出再重播。四版 README 直接引用这些文件。官网首页使用其中的中英文版本，同步方法见官网仓库 README 的「品牌资源」。

## 9. 冒烟脚本

在隔离测试库上启动代理服务和管理后台，执行 `npm run test:gateway:node-smoke`。Postgres 也可使用 `npm run test:gateway:postgres-smoke`，两个命令共用测试实现。启用管理写入检查时，脚本会创建并清理测试用户和密钥。并发扣费与钱包幂等性通过 `npm run test:gateway:sql-storage-smoke` 验证。运行条件和其他场景见[冒烟脚本说明](../../scripts/smoke/README.md)。

---

**相关文档**：[Cloudflare 部署](../operators/deployment/cloudflare.md) · [API 总览](./api/README.md)
