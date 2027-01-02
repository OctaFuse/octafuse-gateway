<div align="center">
  <img src="./docs/assets/brand/octafuse-symbol.svg" alt="OctaFuse" width="64" height="64" />
  <h1>OctaFuse Gateway</h1>
  <p>
    <strong>Open-source, self-hostable AI gateway built for Agents and multimodal workloads</strong><br />
    Unify multi-provider models, Agent tools, and remote MCP servers behind one endpoint—with fine-grained routing, three-ledger billing, log analytics, and system integration.
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL%20v3-blue.svg" alt="License: AGPL v3" /></a>
    <a href="https://github.com/OctaFuse/octafuse-gateway/releases"><img src="https://img.shields.io/github/v/release/OctaFuse/octafuse-gateway?sort=semver&display_name=tag&color=2f80ed" alt="Release" /></a>
    <a href="https://github.com/OctaFuse/octafuse-gateway/actions/workflows/verify-package-versions.yml"><img src="https://github.com/OctaFuse/octafuse-gateway/actions/workflows/verify-package-versions.yml/badge.svg" alt="Package Versions" /></a>
    <a href="./.nvmrc"><img src="https://img.shields.io/badge/Node.js-24.x-339933?logo=node.js&logoColor=white" alt="Node.js 24.x" /></a>
    <a href="https://octafuse.dev/en/docs/deploy/cloudflare/"><img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers + D1" /></a>
    <a href="https://octafuse.dev/en/docs/deploy/docker/"><img src="https://img.shields.io/badge/Docker-Postgres%20%2F%20MySQL-2496ED?logo=docker&logoColor=white" alt="Docker" /></a>
  </p>

  <p>
    <a href="https://octafuse.dev/en/">Website</a> ·
    <a href="https://octafuse.dev/en/docs/quick-start/">Quick Start</a> ·
    <a href="https://octafuse.dev/en/catalog/providers/">Providers Catalog</a> ·
    <a href="https://octafuse.dev/en/catalog/models/">Models Catalog</a> ·
    <a href="https://octafuse.dev/en/catalog/mcp/">MCP Catalog</a> ·
    <a href="https://octafuse.dev/en/updates/">Releases</a>
  </p>

  <p>
    <strong>Languages:</strong> <a href="./README.md">中文</a> · English · <a href="./README.ja.md">日本語</a> · <a href="./README.ko.md">한국어</a>
  </p>
</div>

<p align="center">
  <img src="./docs/assets/brand/gateway-flow-en.svg" width="728" alt="Agents and business apps call models and tools through OctaFuse. The gateway tracks usage per user and records list price, upstream cost and user charges separately." />
</p>

> **Open to contributions**: Start with code, testing, docs, or catalog presets. Full-time / part-time core collaborators are also welcome — see [Join Us →](./JOIN_US.md)

## Who Is It For

| Audience | What You Need | How OctaFuse Helps |
|---|---|---|
| **Solo Developers / OPCs** | Consolidate official APIs, Coding Plans, Token Plans, and self-hosted endpoints | One-click import from the Website catalog into a single Base URL; start free on Cloudflare Workers + D1 |
| **Agent & AI App Builders** | Deliver text/multimodal models alongside web search, fetch, and MCP tools | Serve models, `/v1/tools/*` REST tools, and remote MCP (built-in OAuth 2.0) under shared keys and ledgers |
| **Teams & Platform Operators** | Multi-tenant isolation, cost accounting, team permissions, and failover | Three-tier External System → User → API Key hierarchy, three-ledger peak/off-peak billing, and RBAC on Docker + Postgres / MySQL |

## Core Capabilities

- **Multi-Protocol & Multimodal Gateway**: Supports OpenAI (Chat / Responses / Images / Audio / Embeddings), Anthropic, Gemini, plus native DashScope, MiniMax, Volcengine Ark, and ElevenLabs protocols with cross-protocol adaptation. Sync [providers](https://octafuse.dev/en/catalog/providers/) and [models](https://octafuse.dev/en/catalog/models/) directly from the Website catalog with automatic exchange-rate conversion and deterministic geometric icons for custom providers. [Capabilities & boundaries →](https://octafuse.dev/en/docs/capabilities/)
- **Agent Tools & MCP Aggregation**: Expose web search, web fetch, deep search, and AI-content detection via `/v1/tools/*`, and aggregate remote Streamable HTTP MCP servers with tool review at `/mcp`. Built-in OAuth 2.0 authorization server with presets for Claude Code, Cursor, VS Code, and Codex. [Tools, MCP & OAuth guides →](https://octafuse.dev/en/docs/guides/mcp/)
- **Fine-Grained Routing & High Availability**: Configure per-surface route pools with four strategies—including **Prompt Cache affinity (`hash_affinity`)**, weighted random, priority weights, and round robin—paired with tiered failover, circuit breaking, sticky bindings, and provider/route default parameters. [Routing & failover guide →](https://octafuse.dev/en/docs/guides/routing/)
- **Three-Ledger Billing & Multi-Tenant Governance**: Isolate tenants by External System, User, and API Key with recurring subscription quotas plus permanent top-up balances. Every request records **catalog price, provider cost, and user charge** separately, with time-of-day multipliers, user model factors, and rate limits. [Billing & quota guide →](https://octafuse.dev/en/docs/guides/billing/)
- **Admin Console, RBAC & Log Analytics**: Full web console featuring a live dashboard, decoupled request logs, auto-refreshing usage and reliability analytics, plus Playground and Simulator for direct testing. Includes role-based access control (RBAC), four independent secret-read permissions, and permission audit logs. [System integration & logs →](https://octafuse.dev/en/docs/guides/integration/)

## Why OctaFuse

| Focus Area | OctaFuse Design | Best Suited For |
|---|---|---|
| **Built for Agents** | Native REST search/fetch tools and remote MCP + OAuth 2.0 alongside model routing | Serving both models and tools to IDEs and Agents through one endpoint |
| **Edge + Container Stack** | Runs natively on both Cloudflare Workers + D1 and Docker + Postgres / MySQL | Low-cost serverless start or self-hosted production clusters |
| **Three Ledgers & Time Pricing** | Tracks catalog price, upstream cost, and user charge with weekday/weekend schedules | Internal chargebacks, cost transparency, and commercial resale |
| **Live Website Catalog** | Provider, model, and remote MCP templates are maintained in [`catalog/`](./catalog/README.md) and auto-synced to `octafuse.dev` with exchange-rate conversion, decoupled from releases | Staying current on new models, regional endpoints, and remote MCP presets without upgrading Gateway first |

## Admin Console Preview

### Route topology and protocol endpoints

![OctaFuse route topology and multi-protocol surfaces overview](./docs/assets/screenshots/routes-overview.webp)

### Live Dashboard: Traffic, Success Rate, Latency & Cost

![Dashboard: trend analysis, percentiles, cache hit share, and error breakdown](./docs/assets/screenshots/dashboard.webp)

### MCP Aggregation & Built-in OAuth 2.0

![MCP & OAuth 2.0: built-in authorization server, app presets, and user grants](./docs/assets/screenshots/mcp-oauth.webp)

<details>
<summary><strong>More screenshots: Request Logs &amp; Model Three-Ledger Usage Analytics</strong></summary>

#### Decoupled Request Logs & Multi-Type Filters

![Request Logs: model and tool filters, latency breakdown, and three-ledger billing](./docs/assets/screenshots/request-logs.webp)

#### Model Usage, Cache Hit Rate & Three-Ledger Billing

![Model Usage: per-model requests, Prompt Cache hit rate, and Standard/Charged/Metered ledgers](./docs/assets/screenshots/model-usage.webp)

</details>

## 5-Minute Quick Start

### Option 1: Docker Compose Quickstart (Recommended for Self-Hosting)

Requires Docker and Docker Compose (v2.20+):

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
docker compose -f docker/compose/quickstart.yml up --build
```

Once running, Proxy listens on `http://localhost:8787` and Admin Console on `http://localhost:8789` (local quickstart credentials: **`admin` / `changeme`**).

### Option 2: Cloudflare Workers + D1 (Local Dev & Edge Deploy)

Requires **Node.js 24.x**; run Proxy and Admin in two terminals:

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
npm ci
npm run db:migrate

# Terminal 1 — Proxy (:8787)
npm run dev:proxy

# Terminal 2 — Admin Console (:8789, default credentials: admin / admin)
npm run dev:admin
```

Ready to deploy to Cloudflare Workers + D1:

```bash
npx wrangler login
npm run bootstrap:cloudflare
```

**First-call checklist**: Sign in to Admin → import a **Provider** and set its API key → import a **Model** → add a **Route** (test in Playground) → create a **User & API Key** and send your first request. See [Quick Start](https://octafuse.dev/en/docs/quick-start/) and [Connect Clients](https://octafuse.dev/en/docs/guides/clients/) for `curl` and SDK examples; change default passwords and use least-privilege integration keys before going to production.

## Documentation

See [octafuse.dev](https://octafuse.dev/en/docs/) for product guides and deployment tutorials. To run this checkout, start with the [repository quickstart](./docs/users/quickstart.md). API contracts, operations and migrations are documented alongside each release.

| Goal | Link |
|---|---|
| Run your first model request | [Quick Start](https://octafuse.dev/en/docs/quick-start/) · [Connect SDKs & IDEs](https://octafuse.dev/en/docs/guides/clients/) |
| Check supported protocols and modalities | [Capabilities & Boundaries](https://octafuse.dev/en/docs/capabilities/) · [Providers](https://octafuse.dev/en/docs/guides/providers/) · [Models](https://octafuse.dev/en/docs/guides/models/) |
| Configure routing, tools, and MCP | [Routing & Failover](https://octafuse.dev/en/docs/guides/routing/) · [REST Services](https://octafuse.dev/en/docs/guides/tools/) · [MCP & OAuth](https://octafuse.dev/en/docs/guides/mcp/) |
| Manage users, quotas, logs & analytics | [Users](https://octafuse.dev/en/docs/guides/users/) · [Billing & Quotas](https://octafuse.dev/en/docs/guides/billing/) · [Request Logs](https://octafuse.dev/en/docs/guides/request-logs/) · [Analytics](https://octafuse.dev/en/docs/guides/analytics/) |
| Production deploy, upgrades, and integration | [Deployment Overview](https://octafuse.dev/en/docs/deploy/overview/) · [Upgrades & Migrations](https://octafuse.dev/en/docs/deploy/upgrades/) · [System Integration](https://octafuse.dev/en/docs/guides/integration/) |
| Contributing, internal APIs, migrations, catalog PRs | [Repository Docs Index](./docs/README.md) · [AGENTS.md](./AGENTS.md) · [octafuse-website](https://github.com/OctaFuse/octafuse-website) |

## Contributing & License

- Community & collaboration: [JOIN_US.md](./JOIN_US.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [SECURITY.md](./SECURITY.md) · [docs/CONVENTIONS.md](./docs/CONVENTIONS.md)
- License: **GNU Affero General Public License v3.0 (AGPLv3)** — see [LICENSE](./LICENSE).
