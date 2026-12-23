# Gateway smoke scripts

仓库内**保留**的冒烟脚本用于：（1）对**已启动**的 Node Proxy / Admin 发 HTTP，验证核心路由与可选管理写路径（含**同一用户多 key**与**级联删用户**）；（2）对 **`@octafuse/core`** 关键写路径做 **mock DB** 单测；（3）在配置 **`DATABASE_URL`** 时直连 Postgres/MySQL，验证 **`insertRequestUsageAndChargeTx` 并发累加**（与 Proxy `recordUsage` 相同存储路径）。它们**不是**运行时转发逻辑的一部分。

## 1. Node + SQL（Postgres / MySQL 等）

实现位于 **`test-node-core-routes.ts`**。`test-postgres-core-routes.ts` 为历史文件名入口，与前者共用同一套逻辑。

先按文档启动 **Proxy**（及可选 **Admin**），在仓库根：

```bash
npm run test:gateway:node-smoke
# 或（与上式等价实现，名称保留）
npm run test:gateway:postgres-smoke
```

环境变量与开关见 **`test-node-core-routes.ts` 文件头注释**（`GATEWAY_BASE_URL`、`GATEWAY_MASTER_*`、`GATEWAY_SMOKE_SKIP_ADMIN` 等）。

## 2. Core 写路径（无需 Proxy）

```bash
npx tsx --test scripts/smoke/test-critical-write-paths.ts
```

使用 `node:test` + mock D1 / Postgres 客户端，校验 `createApiKeyWithAudit` 等批处理 / 事务边界。

## 3. Postgres / MySQL：存储层并发扣费（与 Proxy 同一路径）

```bash
npm run test:gateway:sql-storage-smoke
```

直连 **`DATABASE_URL`**（`DATABASE_DRIVER` 默认 `postgres`，MySQL 须显式 `mysql`），在同一 `users` 下并发调用 `insertRequestUsageAndChargeTx`，断言 `budget_spent` 原子累加，并覆盖并发钱包入账与不扣费日志写入；结束 **`deleteUserHard`** 清理。**非严格模式下未配置 `DATABASE_URL` 时脚本退出 0（跳过）；配置无效或严格模式下缺少配置均失败**。

**D1**：单 Worker 内 `batch()` 串行；生产语义与 SQL 累加一致；端到端可依赖 **`npm run test:gateway:node-smoke`**（对真实 Admin + Proxy + D1 发 HTTP）。

本地可顺序执行（需已启动 Proxy/Admin 时再跑第 1 步）：

```bash
npm run test:gateway:node-smoke
npm run test:gateway:sql-storage-smoke   # 无 DATABASE_URL 则跳过
npx tsx --test scripts/smoke/test-critical-write-paths.ts
```

### PostgreSQL 流式计费

在已迁移的隔离测试库上运行 `GATEWAY_SMOKE_STRICT=1 npm run test:gateway:sql-storage-smoke`，会额外执行 `test-postgres-stream-billing.mts`。脚本在回环端口启动 Node 代理和本地上游，按 Claude Haiku 实测的事件顺序和用量构造精简的 SSE 流，替换正文和标识，无需供应商密钥。测试实例的断连等待上限为 1 秒，不修改数据库中的全局配置。

| 客户端和上游行为 | 请求状态 | 结算用量（输入 / 输出） |
| --- | --- | --- |
| 客户端读到流结束 | `success` | 34 / 86 |
| 客户端收到正文后断开，上游随后返回最终用量 | `cancelled` | 48 / 44 |
| 客户端收到正文后断开，上游保持静默直到等待到期 | `cancelled` | 62 / 1（首帧用量） |

每次请求都按网关请求 ID 核对请求日志、预算变化和唯一一条 `usage_charge` 审计。计费规则见[流式计费与取消](../../docs/developers/reference/streaming-billing.md#客户端取消与计费)。

## CI 严格检查

`Docker Compose Smoke (node-pg)` 先启动临时 Postgres，通过迁移镜像应用全部迁移，再构建并启动 Proxy 与 Admin。
CI 设置 `GATEWAY_SMOKE_STRICT=1` 并显式提供临时库的管理凭证，执行管理读写、审计、多 Key、MCP 接入、并发扣费与流式计费检查；缺少数据库配置、跳过关键检查或请求失败都会导致任务失败。
数据库与容器在任务结束时删除，不访问生产环境。

`npm run test:unit` 包含关键写入事务契约与冒烟配置回归；`npm run typecheck` 检查所有包，包含 Core 测试源码。
CI 还执行生产依赖审计（`scripts/ci/audit-prod.mjs`，仅对上游无修复版本的通告做带过期时间的豁免）、管理后台静态检查与 Proxy 打包检查。开发依赖审计需另行运行 `npm audit`。

## 4. 协议与路由的手工回归

已移除未在 `package.json` 声明依赖的 OpenAI / Anthropic / Gemini **官方 SDK** 示例脚本。需要测上游协议时，请用 **curl**、自写小脚本，或在你自己的客户端里把 `baseURL` 指到本网关；`model_routes` 的 **`custom_params`** 与请求体合并顺序仍为：

1. `custom_params`
2. 用户请求体（用户字段优先）

可在管理后台配好路由后，用「不传某字段 / 显式覆盖」做回归。

### DashScope 实时 ASR（需真实上游）

`test-dashscope-realtime-asr.ts` **不进 CI**。未设置 `GATEWAY_API_KEY` 或 `GATEWAY_REALTIME_PCM` 时跳过。需要已启动的代理服务、已配置的流式 ASR 路由，以及 16 kHz / 16 bit / 单声道裸 PCM：

```bash
ffmpeg -i speech.wav -ar 16000 -ac 1 -f s16le speech.pcm
GATEWAY_API_KEY=sk-... GATEWAY_REALTIME_PCM=./speech.pcm npx tsx scripts/smoke/test-dashscope-realtime-asr.ts
```

可选 `GATEWAY_MASTER_URL` + `GATEWAY_MASTER_KEY` 核对请求日志里 `billing_kind=audio_per_second` 且状态为成功。脚本结束时不带 Close 码关闭套接字，用于回归 Node 运行时的保留码记账。

### ElevenLabs 实时 WebSocket（需真实上游）

`test-elevenlabs-realtime.ts` **不进 CI**。覆盖 `/elevenlabs/v1/text-to-speech/{voice_id}/stream-input` 与 `/elevenlabs/v1/speech-to-text/realtime`（不含 multi-stream-input）。需要已启动的代理服务和对应实时路由；TTS 只需 `GATEWAY_ELEVENLABS_VOICE_ID`，STT 需要 16 kHz / 16 bit / 单声道裸 PCM。两项都不设时跳过：

```bash
GATEWAY_API_KEY=sk-... GATEWAY_ELEVENLABS_VOICE_ID=<voice_id> GATEWAY_REALTIME_PCM=./speech.pcm npx tsx scripts/smoke/test-elevenlabs-realtime.ts
```

可选 `GATEWAY_MASTER_URL` + `GATEWAY_MASTER_KEY` 核对请求日志（TTS `audio_per_character`、STT `audio_per_second`）。实时会话的用量由网关按客户端发出的文本字符 / 音频字节估算，需与 ElevenLabs 控制台对账。

### RBAC 文档契约与迁移升级回归（手工专项）

`test-admin-rbac-document.ts` 与 `test-admin-upgrade-preserve.ts` 用于在隔离实例上执行 RBAC 接口契约与增量迁移回归（不进 CI）：

```bash
# RBAC 契约回归（postgres | mysql | d1；SQL 驱动需将 DATABASE_URL 指向回环库 rbac_retest*）
npx tsx --tsconfig packages/admin/tsconfig.json scripts/smoke/test-admin-rbac-document.ts postgres

# 迁移保留回归（postgres | mysql；DATABASE_URL 须指向专用回环库 rbac_retest*）
npx tsx scripts/smoke/test-admin-upgrade-preserve.ts postgres
```

### MySQL 排序规则与文本参数检查

`test-mysql-schema-collation.ts` 检查 `DATABASE_URL` 指向的已迁移 MySQL 库，表和文本列须全部为 `utf8mb4_bin`。CI 的 `smoke-mysql` 任务在默认排序规则的空库上执行迁移后运行此检查。

执行 `npx tsx scripts/smoke/test-mysql-text-parameters.ts` 可验证含撇号和反斜杠的文本参数能否原样返回。脚本使用 `DATABASE_URL` 连接测试库，只在自己的会话中切换 `NO_BACKSLASH_ESCAPES`。CI 在并发扣费与钱包幂等冒烟之前运行此检查。

## 说明

`test-postgres-core-routes` 名称中的 “postgres” 为历史遗留：脚本对 **任意** `DATABASE_DRIVER` 下的 Node 网关同样适用（见 `test-node-core-routes.ts` 内 `smokeLabel()`）。
