# 快速开始

在本机用 D1 启动代理服务（Proxy）与管理后台（Admin），发出一次模型请求。希望直接用容器体验时，见[官网快速开始](https://octafuse.dev/zh/docs/quick-start/)或[仓库 Docker 部署手册](../operators/deployment/docker.md)。

使用 Node.js 24.x 和 npm。在仓库根目录安装锁文件指定的依赖。使用 nvm 时，进入仓库后执行 `nvm install` 即可安装并启用 `.nvmrc` 指定的版本。

```bash
git clone https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
npm ci
```

## 1. 本机启动（本地 D1）

本地开发无需登录 Cloudflare。

```bash
npm run db:migrate
npm run dev:proxy
```

在另一个终端进入同一仓库根目录，启动管理后台。

```bash
npm run dev:admin
```

| 服务 | 地址 / 位置 |
|------|-------------|
| 代理服务 Worker | `http://127.0.0.1:8787` |
| 管理后台 preview | `http://127.0.0.1:8789` |
| 控制台登录 | `admin` / `admin`（本地默认；首次 `dev:admin` 会自动生成 `packages/admin/.dev.vars`） |
| D1 本地状态 | `./.wrangler/state` |
| 管理 API Bearer | 登录后台后在 **系统 → 集成密钥** 创建（管理 API 使用，不是网页密码） |

两个服务就绪后，打开管理后台，并在新终端检查代理服务是否返回 HTTP 200。

```bash
curl -i http://127.0.0.1:8787/health
```

本机验证可直接跳到第 3 步。

## 2. 部署到 Cloudflare

在仓库根目录登录 Cloudflare 账号，部署代理服务、管理后台和共享 D1 数据库。

```bash
npx wrangler login
npm run bootstrap:cloudflare
```

完成后按终端提示核对 `GATEWAY_URL` / `GATEWAY_MASTER_URL`，并用 `GET $GATEWAY_URL/health` 做健康检查。

完整说明：[operators/deployment/cloudflare-quickstart.md](../operators/deployment/cloudflare-quickstart.md)。运维与 Workers Builds：[operators/deployment/cloudflare.md](../operators/deployment/cloudflare.md)。

## 3. 打开管理后台后配置

1. 按[配置指南](./configuration.md)添加供应商（Provider）和模型，建立 `openai.chat` 路由。
2. 在调试台（Playground）验证上游。创建有可用额度的用户，签发用户 API 密钥。
3. 将[最小请求](./connect-clients.md#openai-兼容)中的地址、用户密钥和模型 ID 换成自己的值。上云后使用部署输出的代理服务地址。
4. 在请求日志（Request Logs）中核对模型、实际上游、用量和扣费。

## 生产前必须改的默认值

- 修改管理后台登录密码（本地默认 `admin` / `admin` **仅本机**；上云用 bootstrap / Worker Secret 设强密码）。
- 登录后台为外部集成创建具名、最小权限的 Admin API Key；升级环境确认切换完成后轮换或吊销 `legacy-master`。
- 为供应商 API Key、数据库连接串、管理后台密码和 Cloudflare 凭证使用部署平台的 secret / env 管理能力。

敏感信息规则见 [CONVENTIONS.md](../CONVENTIONS.md)。

## 其它部署路径

| 场景 | 文档 |
|------|------|
| Docker / Postgres / MySQL 自托管 | [operators/deployment/docker.md](../operators/deployment/docker.md) |
| 部署模式总览 | [operators/deployment/README.md](../operators/deployment/README.md) |
