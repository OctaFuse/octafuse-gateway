# Docker 部署（Postgres 或 MySQL）

代理服务（Proxy）负责模型请求，管理后台（Admin）提供控制台和 `/api/admin/*`。两个服务连接同一套数据库。首次部署先运行一次性迁移任务，再启动服务。

## 管理后台的 Proxy 基础地址

在 **Admin 容器的运行时环境变量**中设置 `GATEWAY_PROXY_URL=https://gateway.example.com`。REST 服务文档、模拟器和 MCP 接入共用此默认地址；修改变量后重启 Admin，无需重新构建镜像。仓库内置 Compose 模板已透传此变量。

填写浏览器可访问的基础地址，可带反向代理路径前缀；不要填容器主机名、凭证、查询参数或 `/v1`、`/mcp` 接口路径。模拟器与 MCP 测试仍直接从浏览器访问 Proxy，跨域部署需保留原有的 CORS 配置。

优先使用当前浏览器的手动覆盖，其次是部署环境变量；只有在 localhost / 回环地址访问 Admin 时才回退到本地 `:8787`。点击「恢复默认地址」可清除浏览器覆盖。旧的独立浏览器配置会作为兼容回退读取（REST、模拟器、MCP 顺序）；首次保存共享地址或恢复默认时清理旧项。API Key 不随地址共享，也不存入此配置。

## 1. 本文覆盖范围

本文聚焦 **Full self-hosted PG / MySQL**（以及 Hybrid 中代理服务侧容器）的镜像、环境变量、Compose 与迁移。完整拓扑矩阵（含 Cloudflare 全托管）见 **[runtime-data.md](../../developers/architecture/runtime-data.md)**。

> 代理服务不暴露 `/admin/*`；管理 HTTP 全部由管理后台在 **`/api/admin/*`** 提供。

## 2. 环境变量

### gateway-proxy 容器

|变量|必填|说明|
|------|------|------|
|`DATABASE_DRIVER`|否|与 `DATABASE_URL` 命名对齐。省略默认 `postgres`；MySQL 须 `mysql`（或 `mysql2`）。|
|`DATABASE_URL`|是|Postgres 或 **`mysql://`** 连接串（与所选驱动一致）|
|`PORT`|否|默认 `8787`|
|`*_TIMEOUT_MS`（`STREAM_*` / `IMAGE_*` / `ASR_*` / `TTS_*` / `EMBEDDING_*`）|否|可选兜底。LLM 流式与多模态超时现已统一收口到 **Admin → 系统配置 →「路由与超时」**（`UPSTREAM_TIMEOUT_POLICY`，30s 热生效，免改 compose / 免重启）；仅当 `UPSTREAM_TIMEOUT_POLICY` 未设置且需要容器级覆盖时才需传环境变量（`USAGE_SAFETY_TIMEOUT_MS` 仅支持环境变量，默认 `600000`）。各默认时长与优先级见 [streaming-billing.md](../../developers/reference/streaming-billing.md)。|
|`AUTO_MIGRATE`|否|设为 `1`/`true`/`yes`/`on` 时，容器启动前自动执行幂等迁移（见 §5）。默认关闭。|
|迁移方式（备选）|—|未设 `AUTO_MIGRATE` 时，使用 **`Dockerfile.migrate`** 镜像，通过 `docker compose --profile migrate run --rm migrate` 执行。|

### gateway-admin 容器

|变量|必填|说明|
|------|------|------|
|`DATABASE_DRIVER`|否|与代理服务一致；Node 下省略默认 `postgres`，连 **MySQL 时必须 `mysql`**。|
|`DATABASE_URL`|是|与代理服务 **同一** Postgres 或 MySQL|
|`PORT`|否|默认 Dockerfile 内为 `8789`|
|`ADMIN_USERNAME`|是|控制台登录用户名|
|`ADMIN_PASSWORD`|是|控制台登录密码|
|`ADMIN_COOKIE_SECURE`|否|**可选加固**：为 `admin_session` 加上 `Secure`。默认不设（明文 HTTP / quickstart 可登录）。仅在已用 HTTPS 访问管理后台、并希望进一步限制会话 Cookie 时设 `1`/`true`/`yes`/`on`（见 [§7.3](#73-生产-https-建议)）。|
|`AUTO_MIGRATE`|否|与代理服务相同：真值时启动前自动迁移（见 §5）。默认关闭。|
|`CATALOG_BASE_URL`|否|供应商 / 模型导入目录的 HTTPS 服务地址，默认 `https://octafuse.dev`。无法访问该站点时指向自建镜像。|
|`CATALOG_TIMEOUT_MS` / `CATALOG_TTL_MS`|否|单次请求超时（默认 `3000`）与缓存时长（默认 `300000`），单位毫秒。|
|迁移方式（备选）|—|未设 `AUTO_MIGRATE` 时：迁移由 `migrate` 服务独立执行，管理后台仅负责应用进程。|

导入目录的变量只对管理后台生效。仓库内置 Compose 模板没有透传 `CATALOG_*`，需要时在 `gateway-admin` 的 `environment` 中自行添加。目录缓存仅保存在 Admin 容器的内存中，容器重启后会清空。缓存失效时的行为和镜像接口见[目录数据来源](../../developers/reference/provider-import-presets.md#数据来源)。

迁移会把数据库中原有 `system_config.MASTER_KEY` 复制为普通全权限集成密钥 `legacy-master`，并删除该配置行。新版认证只读取 `admin_api_keys`。部署后请登录后台，在 **系统 → 集成密钥（Integration Keys）** 为外部系统创建具名最小权限 Key。

### 时区与时间查询（重要）

完整约定见 [time-and-timezone.md](../../developers/reference/time-and-timezone.md)。容器侧要点：

- **统一目标**：时间存储与查询窗口按 **UTC**。
- **Postgres**：`DATABASE_URL` 建议带 `options=-c%20timezone%3DUTC`。
- **MySQL**：应用层多写 ISO UTC；若依赖库侧 `CURRENT_TIMESTAMP`，仍须把实例/会话时区设为 UTC。

## 3. 本仓库镜像（本地构建）

在仓库根目录构建镜像。三个 Dockerfile 使用 BuildKit 缓存挂载，构建前通过 `docker buildx version` 确认 Buildx 可用。基础镜像为 `node:24-alpine3.23`，各文件通过同一 SHA-256 摘要固定版本。

| 镜像 | 默认入口与端口 | 运行层内容 |
| --- | --- | --- |
| [代理服务](../../../Dockerfile.proxy) | `node packages/proxy/dist/runtime/node.js`，端口 `8787` | Core 和 Proxy 编译产物，以及 Core、Tool Engines、Proxy 的生产依赖。内部工作区代码已打入代理服务入口。 |
| [管理后台](../../../Dockerfile.admin) | `node packages/admin/node-server.mjs`，端口 `8789` | Next.js standalone、静态资源、自定义 WebSocket 入口、Core 编译产物、数据库驱动和 `ws`。 |
| [迁移任务](../../../Dockerfile.migrate) | [迁移入口脚本](../../../docker/entrypoint.migrate.sh)，执行后退出 | Core 编译产物和构建阶段安装的 Core 依赖，包含 `tsx`、TypeScript 和 esbuild 等开发工具。实际迁移直接用 Node.js 运行编译后的 CLI。 |

三个镜像均包含 Postgres 和 MySQL 迁移 SQL。代理服务和管理后台的健康检查使用 Node.js 内置的 `fetch`，分别请求容器内的 `/health` 和 `/`。

```bash
docker build -f Dockerfile.proxy -t octafuse-proxy:local .
docker build -f Dockerfile.admin -t octafuse-admin:local .
docker build -f Dockerfile.migrate -t octafuse-migrate:local .
```

### 本地验证

在仓库根目录执行 `npm run typecheck` 检查四个工作区。以下命令分别检查代理服务的打包结果和管理后台脱离仓库依赖后的启动情况。

```bash
npm run build -w @octafuse/core
npm run build -w @octafuse/proxy
npm run verify:proxy-bundle
npm run build:docker -w @octafuse/admin
npm run verify:standalone -w @octafuse/admin
```

代理服务的构建脚本检查产物是否残留对 `@octafuse/*` 的外部引用。管理后台的 `build:docker` 使用 Next.js 构建 standalone 并打包自定义入口，`verify:standalone` 把产物复制到临时目录，启动服务并请求 `/dashboard`。Cloudflare 部署使用[单独的 OpenNext 构建流程](./cloudflare.md)。

### 单独启动容器

完成[数据库迁移](#5-数据库迁移postgres-与-mysql)后，在宿主机设置 `DATABASE_URL`、`ADMIN_USERNAME` 和 `ADMIN_PASSWORD`。以下示例使用 Postgres。

```bash
docker run -d --name octafuse-proxy -p 8787:8787 \
  -e DATABASE_DRIVER=postgres -e DATABASE_URL octafuse-proxy:local

docker run -d --name octafuse-admin -p 8789:8789 \
  -e DATABASE_DRIVER=postgres -e DATABASE_URL \
  -e ADMIN_USERNAME -e ADMIN_PASSWORD octafuse-admin:local
```

## GitHub Actions（GHCR 构建与推送）

[发布工作流](../../../.github/workflows/release.yml)推送版本标签后，[镜像工作流](../../../.github/workflows/octafuse-docker-images.yml)通过 Buildx 构建并推送三个镜像的 `linux/amd64` 和 `linux/arm64` 版本，在 GitHub Release 中记录镜像摘要。手动运行工作流可选择镜像与架构，手动构建不创建 Release。发版步骤见[版本发布流程](../../maintainers/release-versioning.md)。

管理后台的构建阶段使用 `--platform=$BUILDPLATFORM`，在构建机原生架构上执行一次 `next build`。管理后台使用 `images.unoptimized`，构建脚本会移除 standalone 中的 `sharp` 和 `@img`，再检查是否残留 `.node` 或 `.so` 文件。检查通过后，两个目标架构分别组装运行镜像。

手动构建至少选择一种架构。标签策略：**commit sha**、**分支名**、**semver**（在版本 tag 上）、**`latest`**（`main` 上手动构建，或 **稳定版 `vX.Y.Z` tag** 推送时）。

推送后的 **GHCR** 镜像名（`github.repository` 转小写，与 workflow 中 `repository_lc` 一致）。本仓库官方镜像为：

- `ghcr.io/octafuse/octafuse-gateway-proxy:vX.Y.Z`
- `ghcr.io/octafuse/octafuse-gateway-admin:vX.Y.Z`
- `ghcr.io/octafuse/octafuse-gateway-migrate:vX.Y.Z`

fork 或其它 GitHub 仓库发布时，格式为 `ghcr.io/<owner>/<repo>-{proxy,admin,migrate}:<tag>`。

若将镜像同步到自建 Harbor 或其它私有 OCI registry，可在该侧做 **mirror / retag**，各 `docker/examples/env.*.example` 中注释给出了与发版一致的示例镜像名（固定 tag），格式如：

- `registry.example.com/example-org/octafuse-gateway-proxy:v2.0.0`
- `registry.example.com/example-org/octafuse-gateway-admin:v2.0.0`
- `registry.example.com/example-org/octafuse-gateway-migrate:v2.0.0`

在 GitHub：**Actions** → **Octafuse Docker Images (GH hosted Ubuntu)** → **Run workflow**（手动路径）。该 workflow 已声明 **`permissions: packages: write`**；若组织策略限制默认 `GITHUB_TOKEN`，请在仓库 **设置（Settings）→ Actions → General** 中放行对 **Packages** 的写入，或改用具备 `write:packages` 的 **PAT** 并配置为 secret。

`docker/examples/env.*.example` 里的 **GHCR** 示例已指向官方 `ghcr.io/octafuse/octafuse-gateway-*`；fork 或其它仓库请改前缀。若使用其它镜像仓库，按各模板文件内注释替换为 `registry.example.com/<namespace>/...`，一般只随版本改 **tag**。

## 4. Docker Compose 样例

### 4.1 本地构建镜像 + 内置 Postgres

在仓库根目录依次启动数据库、执行迁移、启动两个服务。每一步成功后再执行下一步。

```bash
docker compose -f docker/compose/node-pg.yml up -d --wait postgres
docker compose -f docker/compose/node-pg.yml --profile migrate run --rm --build migrate
docker compose -f docker/compose/node-pg.yml up -d --build gateway-proxy gateway-admin
```

### 4.1b 本地构建镜像 + 内置 MySQL 8

内置 MySQL 8.4 的宿主机端口默认为 `3306`，可通过 `MYSQL_HOST_PORT` 调整。模板为三个服务配置同一数据库连接和 `DATABASE_DRIVER=mysql`。

```bash
docker compose -f docker/compose/node-mysql.yml up -d --wait mysql
docker compose -f docker/compose/node-mysql.yml --profile migrate run --rm --build migrate
docker compose -f docker/compose/node-mysql.yml up -d --build gateway-proxy gateway-admin
```

主机端口与 **`8787` / `8789`** 冲突时，仓库内置的 `docker/compose/node-pg.yml`、`node-mysql.yml` 与 `quickstart.yml` 使用 **`GATEWAY_PROXY_HOST_PORT`** / **`GATEWAY_ADMIN_HOST_PORT`**。预构建镜像模板 `docker/examples/*.yml` 则使用 **`GATEWAY_PROXY_PORT`** / **`GATEWAY_ADMIN_PORT`**；两套变量只控制宿主机映射，容器内进程仍为 `8787` / `8789`，不要混用。

### 4.2 预构建镜像（GHCR / 自建 Harbor / 任意私有 registry）

`docker/examples/` 下仅保留当前线上使用的预构建镜像部署形态：代理服务 / 管理后台独立容器，共用外置 Postgres。索引见该目录 **[README.md](../../../docker/examples/README.md)**：

- **仅代理服务**（外置库）：`gateway.proxy.yml` + `env.proxy.example`
- **仅管理后台**（外置库）：`gateway.admin.yml` + `env.admin.example`
- **外置 Postgres 且同机同时起代理服务 + 管理后台**：`gateway.compose.yml` + `env.compose.external.example`
- **第二私有 registry（自建 Harbor 等）**：任选一个与上相同的 `gateway.*.yml` 及对应 `env.*.example`，按文件内注释将镜像前缀替换为 `registry.example.com/<namespace>/...`；宿主机 env 文件放 **`docker/deploy/`**，约定见 **[docker/deploy/README.md](../../../docker/deploy/README.md)**。

外置 Postgres 同机启动示例：

```bash
cd docker/examples
cp env.compose.external.example .env.gateway
# 编辑镜像标签、DATABASE_URL、ADMIN_PASSWORD 等
docker compose --env-file .env.gateway -f gateway.compose.yml --profile migrate run --rm migrate
docker compose --env-file .env.gateway -f gateway.compose.yml up -d
```

## 5. 数据库迁移（Postgres 与 MySQL）

### 一次性迁移任务

第 4 节的 Compose 命令通过 `migrate` 服务运行迁移。使用 `docker/examples/` 预构建模板时，`GATEWAY_MIGRATE_IMAGE` 指定迁移镜像。代理服务、管理后台和迁移任务应使用同一版本，连接同一数据库。

[迁移入口脚本](../../../docker/entrypoint.migrate.sh)默认执行 `node packages/core/dist/migrate/cli.js --driver <驱动>`。`DATABASE_DRIVER` 默认是 `postgres`，MySQL 须指定 `mysql`。传入自定义命令时，入口脚本直接执行该命令。迁移成功后日志输出 `MIGRATE_DONE`，容器正常退出。

单独运行时，在宿主机设置目标库的 `DATABASE_URL` 和 `DATABASE_DRIVER`，执行以下命令。

```bash
docker run --rm -e DATABASE_DRIVER -e DATABASE_URL octafuse-migrate:local
```

### 启动时自迁移（`AUTO_MIGRATE`）

代理服务和管理后台共用[应用入口脚本](../../../docker/entrypoint.app.sh)。默认直接启动服务。设置 `AUTO_MIGRATE=1` 时，容器先执行迁移，成功后再启动应用。迁移失败时容器退出。

```bash
docker run --rm -p 8787:8787 \
  -e AUTO_MIGRATE=1 -e DATABASE_DRIVER=postgres -e DATABASE_URL \
  octafuse-proxy:local
```

两种数据库都用 `schema_migrations` 记录已执行的文件。Postgres 使用 `pg_advisory_lock`，MySQL 使用 `GET_LOCK`，同一数据库的迁移串行执行。

### Postgres

在仓库根目录执行 `npm run db:migrate:pg`。迁移文件位于 [migrations-postgres](../../../packages/core/migrations-postgres/)，`0002_seed.sql` 写入初始系统配置。

### MySQL 8

在仓库根目录配置 MySQL 连接并执行 `npm run db:migrate:mysql`。迁移文件位于 [migrations-mysql](../../../packages/core/migrations-mysql/)，`0002_seed.sql` 写入初始系统配置。已有数据的库迁移失败时，先备份并核对已创建的对象，保留数据卷。

时区建议（避免 `created_at` 查询窗口错位）：

- 推荐将 MySQL 实例/会话统一到 **UTC**（`time_zone = '+00:00'`）。
- 当前 Gateway 关键写路径多数由应用层写入 UTC ISO 字符串，但只要存在数据库侧 `CURRENT_TIMESTAMP`（例如手工 SQL、临时脚本、后续新增默认值），仍会受 MySQL 时区影响。
- 部署后建议做一次自检：

```sql
SELECT @@global.time_zone AS global_tz, @@session.time_zone AS session_tz;
SELECT NOW() AS now_local, UTC_TIMESTAMP() AS now_utc;
```

若 `global_tz` / `session_tz` 不是 `'+00:00'`（或 `UTC`），请先调整实例或连接初始化策略，再进行时间窗口相关排障。

## 6. 非 Docker：本机 Node + Postgres（开发）

按[本地开发与测试](../../developers/local-development.md)配置数据库，在两个终端分别启动代理服务和管理后台。

## 7. 发布后最小验证

1. 代理服务：`GET /health` 成功。
2. 代理服务：`GET /v1/models`（有效 `sk-`）抽样成功。
3. 管理后台：`GET /api/admin/config` 等（`Authorization: Bearer <ADMIN_API_KEY>`，且 Key 具有相应权限）。
4. 管理后台：浏览器打开根路径 `/` 或 `/dashboard`，确认静态资源与页面可加载（standalone 已包含 `HOSTNAME=0.0.0.0` 监听）。

### 7.1 镜像体积与层（可选）

在本机检查镜像大小、各层内容和实际 Node.js 版本。使用 `--entrypoint` 可直接运行版本检查，跳过应用和迁移入口。

```bash
for image in octafuse-proxy:local octafuse-admin:local octafuse-migrate:local; do
  docker image inspect --format '{{.Size}}' "$image"
  docker history "$image"
  docker run --rm --entrypoint node "$image" --version
done
```

### 7.2 与 `docker/compose/node-pg.yml` 对齐的示例

完成迁移后，先用浏览器登录后台并创建至少含 `config.read` 的具名 Admin API Key：

```bash
curl -fsS http://127.0.0.1:8787/health
curl -fsS http://127.0.0.1:8789/api/admin/config \
  -H 'Authorization: Bearer <ADMIN_API_KEY>'
```

### 7.3 生产 HTTPS 建议

管理后台的 `POST /api/auth/login` 使用进程内登录失败锁定：同一来源或全局累计 5 次失败后，新登录请求在 30 分钟冷却期内返回 `429`。阈值写在管理后台守卫模块的具名常量中，本期不从环境变量或数据库读取；重启管理后台进程会清空计数，所以当前仅单机部署有效，分布式部署N台会扩散到5N次访问，如果有需要可以使用Redis等分布式中间件做优化。

管理后台会话 Cookie（`admin_session`）默认**不**带 `Secure`，因此无需额外配置即可用 `http://localhost:8789` 或局域网 IP 登录（quickstart 开箱可用）。

**生产强烈建议**将管理后台（以及对外暴露的代理服务）置于 Nginx / Caddy / Traefik 等 **TLS 反代**之后，使用 HTTPS 访问控制台，避免把管理口明文暴露到不可信网络。

若已通过 HTTPS 访问管理后台，可按需开启可选加固 **`ADMIN_COOKIE_SECURE=1`**（Compose / `.env`），让浏览器仅在 HTTPS 下保存并回传会话 Cookie。该变量不是必需项；不设不影响正常登录。

在 Nginx 的 `http` 块中定义一次连接映射。两个站点都需要转发 WebSocket 升级请求。将示例域名、证书路径和上游地址替换为实际配置。

```nginx
map $http_upgrade $octafuse_connection {
  default upgrade;
  '' close;
}

server {
  listen 443 ssl;
  server_name gateway-admin.example.com;

  ssl_certificate     /etc/nginx/certs/fullchain.pem;
  ssl_certificate_key /etc/nginx/certs/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:8789;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $octafuse_connection;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

同一代理服务对外挂多个主机名时，在反代上列出全部 `server_name`（或为每个主机名写一个指向同一上游的站点块）。代理进程本身不解析主机名，也不读取 `PROXY_CUSTOM_DOMAIN`（该变量仅用于 Cloudflare `gen-wrangler`）：

```nginx
server {
  listen 443 ssl;
  server_name gateway.example.com relay.example.com;

  ssl_certificate     /etc/nginx/certs/fullchain.pem;
  ssl_certificate_key /etc/nginx/certs/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_buffering off;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection $octafuse_connection;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

Caddy（自动申请证书时）：

```caddy
gateway-admin.example.com {
  reverse_proxy 127.0.0.1:8789
}

gateway.example.com, relay.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

回滚：从反代配置中去掉多余主机名并重载；DNS 记录可一并删除。

## 8. 如何更新版本

先备份数据库并阅读[目标版本发布说明](https://github.com/OctaFuse/octafuse-gateway/releases)。默认先迁移数据库，再启动同版本的代理服务和管理后台。涉及停写、版本兼容或维护窗口时，按对应版本的要求操作。跨过迁移 0027 时，先核对 [v2.8.0 的停写和切换顺序](../../releases/2.8.0.md)，可用[只读审计脚本](../migrations/0027-user-wallet-credit-audit.sql)核实回填范围。

### 8.1 预构建镜像（GHCR / 私有 registry）

在部署配置中将 `GATEWAY_PROXY_IMAGE`、`GATEWAY_ADMIN_IMAGE` 和 `GATEWAY_MIGRATE_IMAGE` 固定到目标版本。以下示例沿用第 4.2 节的配置文件，在仓库根目录执行。先拉取三个镜像，确认迁移成功后再启动应用。

```bash
docker compose --env-file docker/examples/.env.gateway -f docker/examples/gateway.compose.yml --profile migrate pull
docker compose --env-file docker/examples/.env.gateway -f docker/examples/gateway.compose.yml --profile migrate run --rm migrate
docker compose --env-file docker/examples/.env.gateway -f docker/examples/gateway.compose.yml up -d gateway-proxy gateway-admin
```

### 8.2 本地构建镜像

检出目标版本，在仓库根目录执行以下命令。MySQL 部署将 `node-pg.yml` 替换为 `node-mysql.yml`。

```bash
docker compose -f docker/compose/node-pg.yml --profile migrate build migrate gateway-proxy gateway-admin
docker compose -f docker/compose/node-pg.yml --profile migrate run --rm migrate
docker compose -f docker/compose/node-pg.yml up -d gateway-proxy gateway-admin
```

### 8.3 升级后验收

同 [§7](#7-发布后最小验证)：`GET /health`、抽样 `GET /v1/models`、管理后台 `GET /api/admin/config` 与控制台可打开。

### 8.4 在管理后台发起更新

软件内不停机更新按 [Swarm 接入指南](./docker-update.md) 一次性接入，使用固定入口和 `start-first` 逐副本替换。每套 Gateway 使用独立数据库和部署目录，分别登录自己的后台更新本套；支持 PostgreSQL/MySQL 和套内多节点代理应用滚动，后台、入口和执行器固定在指定 manager，不提供控制面自动故障接管。普通 Compose 继续使用前述手动部署流程，不会自动迁移部署拓扑。入口位于侧栏底部版本号的版本更新（Version updates）菜单，先准备再明确确认。正常发布不启用维护，迁移或切换结果不明时保留本套目录占用及证据，不自动回滚数据库。

Cloudflare Workers 路径的升级步骤见 [cloudflare-quickstart.md §12](./cloudflare-quickstart.md#12-后续升级)。

---

**相关文档**：[部署索引](./README.md) · [D1 ↔ Postgres 切换](../migrations/d1-postgres-cutover.md) · [本地测试](../../developers/local-development.md)
