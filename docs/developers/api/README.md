# Octafuse API 文档

多协议 AI 能力网关：提供 OpenAI、Anthropic、Gemini 兼容推理，Images、Audio Transcriptions、Agent Tools、用户 API Key、公开能力目录、用量与日志。实现分布在 **`packages/proxy`**（用户协议）、**`packages/admin`**（管理协议）、**`packages/tool-engines`**（Tools 上游引擎客户端，source-only）与共享库 **`packages/core`**。

## 部署形态与 Base URL

生产默认：**Cloudflare**（代理服务与管理后台各部署一个 Worker）+ **D1**。同一套 API 也可跑在 **Node + Postgres / MySQL**（或 Hybrid）；总表见 **[architecture/runtime-data.md](../architecture/runtime-data.md)**。

| 用途 | 运行时（典型） | Base URL（示例） | 路径前缀 |
|------|----------------|------------------|----------|
| 健康检查与用户 API | Proxy（CF Worker 或 Node） | `https://<proxy>/` | `/`、`/health`、`/catalog/*`、`/v1/*`、`/v1beta/*`、`/mcp` 与厂商原生入口 |
| 管理 API | Admin（OpenNext 或 Node） | `https://<admin>/` | **`/api/admin/*`**（服务端重写为内部 `/admin/*`） |

**与实现对齐**：Proxy 路由以 **`packages/proxy/src/app.ts`** 及各 **`packages/proxy/src/routes/**`**（含 **`routes/catalog.ts`**）为准；根路径 JSON 见该文件（`name: octafuse-proxy`）。管理路由以 **`packages/admin/lib/admin-app.ts`** 及 **`packages/admin/lib/routes/admin/**`** 为准。

## 扩展文档

- [代理服务错误码](./error-codes.md)（`X-OctaFuse-Error-Code` 完整清单）
- [运行时与数据存储架构](../architecture/runtime-data.md)（Cloudflare / Node，D1 / Postgres / MySQL）
- [2.0 路由拓扑](../architecture/route-topology.md)（Request Surface → Route Pool → Upstream Target）
- [渠道模型思考参数配置说明](../reference/provider-thinking-configs.md)
- [文生图模型（入口、目录与计费）](../reference/image-models.md)
- [路由策略（hash_affinity / weighted_random / …）](../reference/route-strategies.md)
- [流式计费与客户端取消](../reference/streaming-billing.md)
- [Admin 分层约束](../architecture/admin-layered.md)
- [用户审计日志（`user_audit_logs`）](../reference/user-audit-logs.md)
- Schema 与迁移：D1 在 **`packages/core/migrations-d1/`**（`wrangler.d1.jsonc` 与之同目录）；Postgres 在 **`packages/core/migrations-postgres/`**；MySQL 在 **`packages/core/migrations-mysql/`**

## 基础信息

- **Content-Type**：`application/json`（除非个别接口另有说明）

## 认证方式

| 认证类型 | 使用场景 | 说明 |
|---------|---------|------|
| 无认证 | 健康检查、公开目录 | Proxy：`/`、`/health`、**`GET /catalog/models`**（运行时模型能力发现，见 [用户接口](./user.md#公开模型目录catalog-discovery)） |
| 具名 Admin API Key | 管理接口 | 后台创建并授予资源权限；请求打在 **`{GATEWAY_MASTER_URL}/api/admin/...`**（管理后台根地址） |
| Bearer Token (User Key) | 用户接口 | `sk-…`，请求打在 **Proxy** 的 `/v1/*` 等 |
| `x-api-key` | Anthropic 兼容 | `POST /v1/messages` |
| `?key=` / `x-goog-api-key` | Gemini 兼容 | `POST /v1beta/models/...` |

## API 按权限分类

### [公开接口](./public.md)（Proxy）

| 端点 | 方法 | 描述 |
|------|------|------|
| `/` | GET | 服务名与版本 |
| `/health` | GET | 健康检查 |
| `/catalog/models` | GET | [实例模型目录](./user.md#公开模型目录catalog-discovery)，按路由组列出协议和请求入口，默认包含所有模型类型 |

### [管理接口](./admin.md)（Admin：`/api/admin/*`）

文档正文以 **内部路径 `/admin/*`** 描述（与 Hono 挂载一致）；对外调用时替换为 **`/api/admin/*`**。完整矩阵见 [Admin API 矩阵](./admin.md#admin-api-matrix)。

### [用户接口](./user.md)（Proxy）

| 端点 | 方法 | 描述 |
|------|------|------|
| `/v1/chat/completions` | POST | OpenAI 兼容聊天 |
| `/v1/responses` | POST | OpenAI Responses 透传（流式 / 非流式） |
| `/v1/embeddings` | POST | [OpenAI 兼容向量接口](./user.md#embeddings向量) |
| `/v1/images/generations` | POST | OpenAI 兼容图片生成（见 [image-models](../reference/image-models.md)） |
| `/v1/images/edits` | POST | OpenAI 兼容图片编辑（multipart；Seedream 不适用） |
| `/v1/audio/transcriptions` | POST | OpenAI 兼容语音转写（multipart；`per_second` / `token` 双模式计费，见 [user.md](./user.md#语音转写audio-transcriptions)） |
| `/v1/audio/speech` | POST | OpenAI 兼容语音合成（完整音频 / 流式；按字符计费） |
| `/dashscope/api/v1/services/aigc/multimodal-generation/generation` | POST | DashScope 同步 ASR HTTP 透传（`audio.transcriptions.multimodal`；见 [dashscope-audio](../architecture/dashscope-audio.md)） |
| `/dashscope/api-ws/v1/inference` | GET / WebSocket | DashScope run-task 协议实时 ASR / TTS，模型在 run-task 帧里（见 [dashscope-audio](../architecture/dashscope-audio.md)） |
| `/dashscope/api-ws/v1/realtime?model=` | GET / WebSocket | DashScope Qwen-Realtime session（见 [dashscope-audio](../architecture/dashscope-audio.md)） |
| `/v1/tools/web-search` | POST | Agent Tools：联网搜索（按次计费；Admin Tools 配置 Active 引擎） |
| `/v1/tools/web-fetch` | POST | Agent Tools：网页抓取（按次计费） |
| `/v1/tools/web-deep-search` | POST | Agent Tools：深度检索（搜+读；按次计费） |
| `/v1/tools/ai-detection` | POST | Agent Tools：AI 率检测（按计费字符单元计费） |
| `/v1/tools/pricing` | GET | Agent Tools：只读定价（不含密钥与 Active 引擎名） |
| `/v1/messages` | POST | Anthropic Messages |
| `/v1beta/models/:modelAction` | POST | Gemini 文本与[图片生成](../architecture/gemini-image.md)使用 `generateContent` / `streamGenerateContent`，向量使用 `embedContent` / `batchEmbedContents` |
| `/v1/models` | GET | 模型列表（需用户 Key；OpenAI 兼容形态；默认仅 LLM，排除文生图 / ASR / TTS / 向量；`kind=image` 文生图，`kind=asr` 语音识别，`kind=tts` 语音合成，`kind=audio` 为 ASR + TTS 兼容别名，`kind=embedding` 为向量，`kind=all` 不过滤；可选 `input_modality` / `output_modality` 按输入输出模态包含匹配过滤；规则见 [模型类型](../reference/model-kinds.md)） |
| `/mcp`、`/mcp/{slug}` | POST | [MCP 聚合与单服务入口](../architecture/mcp-gateway.md)，接受用户密钥或 OAuth 访问令牌 |
| `/v1/me` | GET | 预算与元数据 |

## 错误响应

完整清单、HTTP 对照与调用方建议见 **[代理服务错误码](./error-codes.md)**。源码：`packages/proxy/src/services/gateway-error-codes.ts`。

| 场景 | 响应体 |
|------|--------|
| **`/v1/*` 网关自造** | `{ "error": "...", "code": "gateway.*" }`（`error` **保持字符串**；另加响应头 `X-OctaFuse-Error-Code`） |
| Provider 全部熔断（429） | `{ "error": { "code": "circuit.upstream_capacity_exhausted", "type": "upstream_capacity_exhausted", "message": "...", "retry_after_seconds": 30 } }`，并带 `Retry-After` |
| 敏感内容熔断（429） | `{ "error": { "code": "circuit.sensitive_content", ... } }` + `Retry-After`（LLM / images / audio 均可能） |
| 上游 400 客户端错误熔断（400） | `{ "error": { "code": "circuit.client_error", "type": "upstream_client_error_circuit_open", "message": "<回放原文>", ... } }`（**仅** chat / messages / gemini；images / audio **不会**出现此短路） |
| 上游透传非 2xx | **body 不改**；响应头 `X-OctaFuse-Error-Code: upstream.*` |
| **管理接口**：未授权 | 多为 `{ "error": "Unauthorized" }`（401） |
| **管理接口**：业务失败 | 多为 `{ "success": false, "message": "..." }` |

### 固定错误 code（摘要）

响应头 **`X-OctaFuse-Error-Code`** 是分类权威。网关自造错误另在 body 顶层（或嵌套 `error.code`）带同一值。不要只按 HTTP 状态分支（404 可能是 `gateway.model_not_found`、`gateway.no_route` 或 `upstream.not_found`）。

| 前缀 | 含义 |
|------|------|
| `gateway.*` | 请求未出网关 |
| `circuit.*` | 熔断短路（未打上游） |
| `upstream.*` | 已打上游，网关分类 |
| `responses.*` | Responses 会话约束 |

熔断策略见 [proxy-request-lifecycle.md](../architecture/proxy-request-lifecycle.md) §2.2 / §3.2。
