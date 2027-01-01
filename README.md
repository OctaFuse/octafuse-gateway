<div align="center">
  <img src="./docs/assets/brand/octafuse-symbol.svg" alt="OctaFuse" width="64" height="64" />
  <h1>OctaFuse Gateway</h1>
  <p>
    <strong>面向 Agent 与多模态资源的开源自托管 AI 网关</strong><br />
    用一个统一入口整合多厂商模型、Agent 工具与 MCP 服务，内置精细路由、三账本计费、日志分析与系统集成。
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL%20v3-blue.svg" alt="License: AGPL v3" /></a>
    <a href="https://github.com/OctaFuse/octafuse-gateway/releases"><img src="https://img.shields.io/github/v/release/OctaFuse/octafuse-gateway?sort=semver&display_name=tag&color=2f80ed" alt="Release" /></a>
    <a href="https://github.com/OctaFuse/octafuse-gateway/actions/workflows/verify-package-versions.yml"><img src="https://github.com/OctaFuse/octafuse-gateway/actions/workflows/verify-package-versions.yml/badge.svg" alt="Package Versions" /></a>
    <a href="./.nvmrc"><img src="https://img.shields.io/badge/Node.js-24.x-339933?logo=node.js&logoColor=white" alt="Node.js 24.x" /></a>
    <a href="https://octafuse.dev/zh/docs/deploy/cloudflare/"><img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers + D1" /></a>
    <a href="https://octafuse.dev/zh/docs/deploy/docker/"><img src="https://img.shields.io/badge/Docker-Postgres%20%2F%20MySQL-2496ED?logo=docker&logoColor=white" alt="Docker" /></a>
  </p>

  <p>
    <a href="https://octafuse.dev/zh/">官网</a> ·
    <a href="https://octafuse.dev/zh/docs/quick-start/">快速开始</a> ·
    <a href="https://octafuse.dev/zh/catalog/providers/">供应商目录</a> ·
    <a href="https://octafuse.dev/zh/catalog/models/">模型目录</a> ·
    <a href="https://octafuse.dev/zh/catalog/mcp/">MCP 目录</a> ·
    <a href="https://octafuse.dev/zh/updates/">版本动态</a>
  </p>

  <p>
    <strong>语言：</strong>中文 · <a href="./README.en.md">English</a> · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
  </p>
</div>

<p align="center">
  <img src="./docs/assets/brand/gateway-flow-zh.svg" width="728" alt="智能体和业务系统通过 OctaFuse 调用模型与工具，按用户汇总用量，分别核算目录价、采购成本和用户扣费" />
</p>

> **欢迎共建**：无论你是从代码、测试、文档还是目录预设开始，都欢迎参与 OctaFuse；同时招募全职 / 兼职核心伙伴，详见 [参与与共建说明 →](./JOIN_US.md)

## 适合谁

| 典型人群 | 核心诉求 | OctaFuse 如何帮到你 |
|---|---|---|
| **个人开发者 / 超级个体（OPC）** | 手上同时有官方 API、Coding Plan、Token Plan 与自建模型，配置分散 | 从官网目录一键导入供应商与模型，统一成一个 Base URL，可在 Cloudflare Workers + D1 免费起步 |
| **Agent 与 AI 应用开发者** | 智能体不仅需要文本/多模态模型，还要联网搜索、网页抓取和 MCP 工具 | 同一网关同时交付多模态模型、`/v1/tools/*` REST 工具与远程 MCP（内置 OAuth 2.0），共用密钥与账单 |
| **团队与 AI 平台运营方** | 需要子账户隔离、成本核算、多人协作权限与故障自动切换 | 外部系统-用户-API Key 三层架构、三账本与峰谷计价、RBAC 角色审计，支持 Docker + Postgres / MySQL |

## 核心能力

- **多协议与多模态统一接入**：支持 OpenAI（Chat / Responses / Images / Audio / Embeddings）、Anthropic、Gemini 及阿里云百炼、MiniMax、火山方舟、ElevenLabs 原生协议，并支持跨协议适配。管理后台直接从官网同步 [供应商](https://octafuse.dev/zh/catalog/providers/) 与 [模型](https://octafuse.dev/zh/catalog/models/)，按汇率自动补全刊例价，自定义供应商还支持随机几何图标。[查看支持能力与边界 →](https://octafuse.dev/zh/docs/capabilities/)
- **Agent 工具与 MCP 聚合**：通过 `/v1/tools/*` 统一接入联网搜索、网页抓取、深度搜索与 AI 检测工具，并通过 `/mcp` 聚合远程 Streamable HTTP MCP 服务、逐项审核工具定义。内置 OAuth 2.0 授权服务器与 Claude Code / Cursor / VS Code / Codex 预设，支持一键签发客户端访问。[了解 REST 工具与 MCP / OAuth →](https://octafuse.dev/zh/docs/guides/mcp/)
- **精细路由与高可用保障**：围绕每个请求入口配置独立路由池，支持 **Prompt Cache 亲和（`hash_affinity`）**、加权随机、权重优先级与轮转四种策略，配合分层主备、故障转移、熔断隔离、粘性会话与供应商/路由级默认请求参数。[查看路由与故障转移指南 →](https://octafuse.dev/zh/docs/guides/routing/)
- **三账本计费与多租户治理**：外部系统、用户与 API Key 三层隔离，兼容周期订阅额度与永久加油包双额度。每次调用分别记录**目录价、实际成本价与用户扣费**三本账，支持分时峰谷倍率、用户级模型折扣与限流。[查看额度与计费指南 →](https://octafuse.dev/zh/docs/guides/billing/)
- **管理后台、RBAC 与日志分析**：开箱即用的可视化控制台，提供实时仪表盘、解耦跨表关联的请求日志、支持自动刷新的用量与可靠性分析，以及调试台 / 模拟器直连排查；支持 RBAC 多角色管理、四项独立敏感明文权限与权限审计。[查看请求流程与系统集成 →](https://octafuse.dev/zh/docs/guides/integration/)

## 为什么选择 OctaFuse

| 关注维度 | OctaFuse 的设计取舍 | 常见场景 |
|---|---|---|
| **Agent 交付** | 模型路由之外原生内置搜索/抓取 REST 工具与远程 MCP + OAuth 2.0 授权 | 让 IDE 与 Agent 通过单一端点同时获取模型与工具 |
| **边缘 + 容器双栈** | 同一套网关原生支持 Cloudflare Workers + D1 与 Docker + Postgres / MySQL | 个人低成本边缘部署，或企业私有化集群 |
| **三账本与时段计价** | 每笔请求独立核算目录价、采购成本与用户扣费，并支持工作日/周末分时倍率 | 内部部门分摊、成本透明化与对外计费运营 |
| **官网目录联动** | 供应商、模型与远程 MCP 模板统一维护在 [`catalog/`](./catalog/README.md) 并自动同步至 `octafuse.dev` 发布，支持汇率换算，不绑定 Gateway 发版节奏 | 随时一键同步最新模型规格、区域端点与远程 MCP 模板 |

## 管理后台一览

### 路由拓扑与多协议入口

![OctaFuse 路由拓扑与多协议入口总览](./docs/assets/screenshots/routes-overview.webp)

### 实时仪表盘：流量、成功率、延迟与成本

![仪表盘：流量趋势、成功率、延迟分位、缓存命中与错因拆解](./docs/assets/screenshots/dashboard.webp)

### MCP 聚合与内置 OAuth 2.0 授权

![MCP 与 OAuth 2.0：支持内置授权服务器、应用预设与用户授权管理](./docs/assets/screenshots/mcp-oauth.webp)

<details>
<summary><strong>展开更多界面截图：请求日志与模型三账本用量分析</strong></summary>

#### 请求日志与多维筛选

![请求日志：覆盖模型与工具类型筛选、耗时拆解与三账本明细](./docs/assets/screenshots/request-logs.webp)

#### 模型用量、缓存命中与三账本分析

![模型用量分析：按模型统计请求量、Prompt Cache 命中率与目录价/用户价/成本价三账本](./docs/assets/screenshots/model-usage.webp)

</details>

## 5 分钟快速开始

### 方式一：Docker Compose 一键体验（推荐自托管）

需准备 Docker 与 Docker Compose（v2.20+）：

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
docker compose -f docker/compose/quickstart.yml up --build
```

启动后即可访问代理服务 `http://localhost:8787` 与管理后台 `http://localhost:8789`（本地示例账号 **`admin` / `changeme`**）。

### 方式二：Cloudflare Workers + D1 本地运行与部署

需 **Node.js 24.x**，在两个终端分别启动代理与管理后台：

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
npm ci
npm run db:migrate

# 终端 1：启动代理服务 (http://127.0.0.1:8787)
npm run dev:proxy

# 终端 2：启动管理后台 (http://127.0.0.1:8789，默认账号 admin / admin)
npm run dev:admin
```

准备好直接上云时，登录 Wrangler 后一键初始化部署：

```bash
npx wrangler login
npm run bootstrap:cloudflare
```

**最短配置闭环**：登录管理后台 → 导入**供应商**并填入密钥 → 导入**模型** → 添加**路由**（用调试台直连测试）→ 创建**用户与 API Key** 并发起第一条调用。完整 `curl` 示例与配置细节见官网 [快速开始](https://octafuse.dev/zh/docs/quick-start/) 与 [接入客户端](https://octafuse.dev/zh/docs/guides/clients/)；用于生产环境前请修改默认密码并创建最小权限集成密钥。

## 文档导航

日常配置与部署教程见 [OctaFuse 官网文档](https://octafuse.dev/zh/docs/)。运行当前源码见[仓内快速开始](./docs/users/quickstart.md)，API 契约、运维和迁移细节请查阅对应版本的仓内文档。

| 你想做什么 | 推荐入口 |
|---|---|
| 从零跑通第一次模型调用 | [官网快速开始](https://octafuse.dev/zh/docs/quick-start/) · [接入 SDK 与 IDE](https://octafuse.dev/zh/docs/guides/clients/) |
| 了解支持的协议、多模态与边界 | [支持能力与边界](https://octafuse.dev/zh/docs/capabilities/) · [供应商](https://octafuse.dev/zh/docs/guides/providers/) · [模型](https://octafuse.dev/zh/docs/guides/models/) |
| 配置路由策略、故障转移与默认参数 | [路由与故障转移](https://octafuse.dev/zh/docs/guides/routing/) · [REST 工具](https://octafuse.dev/zh/docs/guides/tools/) · [MCP 与 OAuth](https://octafuse.dev/zh/docs/guides/mcp/) |
| 管理用户、额度、三账本与审计 | [用户](https://octafuse.dev/zh/docs/guides/users/) · [额度与计费](https://octafuse.dev/zh/docs/guides/billing/) · [请求日志](https://octafuse.dev/zh/docs/guides/request-logs/) · [分析](https://octafuse.dev/zh/docs/guides/analytics/) |
| 生产部署、版本升级与系统集成 | [部署选择](https://octafuse.dev/zh/docs/deploy/overview/) · [升级与迁移](https://octafuse.dev/zh/docs/deploy/upgrades/) · [系统集成](https://octafuse.dev/zh/docs/guides/integration/) |
| 二次开发、内部 API、迁移脚本与目录贡献 | [仓内技术文档索引](./docs/README.md) · [AGENTS.md](./AGENTS.md) · [octafuse-website](https://github.com/OctaFuse/octafuse-website) |

## 参与共建与开源协议

- 贡献与长期共建：[参与与共建说明](./JOIN_US.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [SECURITY.md](./SECURITY.md) · [docs/CONVENTIONS.md](./docs/CONVENTIONS.md)
- 开源协议：**GNU Affero General Public License v3.0（AGPLv3）**，详见 [LICENSE](./LICENSE)。
