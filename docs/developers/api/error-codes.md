# 代理服务错误码

用户侧 `/v1/*`、`/v1beta/*` 的分类权威是响应头 **`X-OctaFuse-Error-Code`**。调用方应先按该值分支，再看 HTTP 状态与 `error` 文案。HTTP 状态**不唯一**（例如 404 可能是模型不存在、没有可用路由，或上游 `upstream.not_found`）。

源码清单：[`packages/core/src/lib/gateway-error-codes.ts`](../../../packages/core/src/lib/gateway-error-codes.ts)（Proxy 侧重导出自 [`packages/proxy/src/services/gateway-error-codes.ts`](../../../packages/proxy/src/services/gateway-error-codes.ts)）。增删 code 时必须同步本文与 [error-handling-matrix.md](../architecture/error-handling-matrix.md)。

生命周期、熔断与完整分类策略总表见 [error-handling-matrix.md](../architecture/error-handling-matrix.md) 与 [proxy-request-lifecycle.md](../architecture/proxy-request-lifecycle.md)。本文只列对接契约。

## 怎么读

1. 读 **`X-OctaFuse-Error-Code`**（所有已走统一错误封装的非 2xx）。
2. 若无该头，再读 body 顶层 `code` 或嵌套 `error.code`。
3. `error` / `error.message` 给人看或打日志，不要当作稳定分支键（上游原文会变）。
4. 需要退避时看 `Retry-After` 或嵌套 `retry_after_seconds`。
5. 排障时读 **`X-OctaFuse-Request-Id`**。若响应包含该头，值对应请求日志主键。提前返回的错误可能没有请求日志，后台写入也可能晚于响应。它和上游透传的 `x-request-id` 不是同一个值。到管理后台的请求日志页按请求 ID 查询即可。聊天、消息和 Responses 的请求日志还会记下消息结构摘要（字段名和 content part 类型），不包含消息正文。

## Body 形状

| 类型 | 形状 | 何时出现 |
|------|------|----------|
| 扁平 | `{ "error": "<字符串>", "code": "gateway.*" }` | 网关自造（鉴权、缺模型、没有可用路由、额度、RPM、选路失败等） |
| 嵌套 | `{ "error": { "code": "circuit.*", "message": "...", "type": "...", ... } }` | 熔断短路 |
| 上游透传 | **不改供应商原文**（`upstream.provider_unavailable` 脱敏 503 除外） | 已打上游的非 2xx；统一在响应头打 `upstream.*` |

管理后台（Admin）`/api/admin/*` **不使用**本清单：未授权多为 `{ "error": "Unauthorized" }`，业务失败多为 `{ "success": false, "message": "..." }`。

智能体工具（Agent Tools）`/v1/tools/*` 在鉴权 / RPM / 中间件额度上会带本清单的 code；工具本身的 400 / 502 / 503 目前多为 `{ "error": "<字符串>" }`，**不一定**有 `X-OctaFuse-Error-Code`。

## 前缀

| 前缀 | 含义 | 建议 |
|------|------|------|
| `gateway.*` | 请求未出网关，或网关在出站前失败 | 按具体 code 决定：改请求、补路由、充值、换 Key，或对瞬时 502 重试 |
| `circuit.*` | 熔断短路，这次没打上游 | 尊重 `Retry-After`；敏感内容不要原样重放 |
| `upstream.*` | 已经打过上游，网关按状态 / 正文分类 | 可重试限流、超时、5xx；不要对内容安全 / 参数错误盲目重试 |
| `responses.*` | OpenAI Responses 会话约束 | 去掉 `previous_response_id` 或改用单上游目标路由池 |

---

## `gateway.*`

| code | HTTP | 典型 `error` | 调用方建议 |
|------|------|----------------|------------|
| `gateway.auth_failed` | 401 | `Missing or invalid API key` / `Invalid API key` | 检查 Key 与放法（Bearer / `x-api-key` / Gemini `key`） |
| `gateway.invalid_json` | 400 | `Invalid JSON body` | 修请求体 |
| `gateway.missing_model` | 400 | `Missing model` | 补 `model`（实时入口是 query） |
| `gateway.invalid_request` | 400 或 **426** | 入参校验失败；实时入口非 WebSocket 升级时为 426 | 按文案改请求；426 改为 WebSocket |
| `gateway.model_not_found` | 404 | `Model not found` | 模型 ID 不在目录；对一下 `GET /v1/models` / `GET /catalog/models` |
| `gateway.no_route` | 404 | `No available route` | 模型在，但当前协议 / operation / 路由组没有可用上游目标。去路由工作台补请求入口或上游目标，不要当成「模型拼写错误」 |
| `gateway.budget_exceeded` | 403 | `Budget exceeded` | 周期额度或永久额度用尽；充值或等重置。不要立刻重试同一请求 |
| `gateway.rate_limited` | 429 | `Rate limit exceeded` | Key 或用户 RPM 超限。按 `Retry-After` 退避，`rpm: 0` 需调整配置。见[请求限流](./user.md#4-请求限流key--用户-rpm) |
| `gateway.maintenance` | 503 | 友好提示，如 `网关维护中，预计 10 分钟后恢复，请稍后再试` | 运营开启了维护模式。按 `Retry-After`（秒）退避后重试，不要立刻重发；响应头另带 `X-OctaFuse-Maintenance: 1`。body 形状随入口协议：OpenAI 系为嵌套 `error`，`/v1/messages` 为 Anthropic `type: "error"`，`/v1beta` 为 Gemini `status: "UNAVAILABLE"`，顶层都有 `code` 与 `message`。拒绝发生在鉴权之前，**不写请求日志、不扣费、不占 RPM**。详见 [维护模式](../../operators/maintenance-mode.md) |
| `gateway.updating` | 503 | `Gateway update in progress. Retry later.` | 仅显式接入Cloudflare计数基线的部署：更新保护关闭准入、当前Version不被允许或计数状态不可信。固定JSON含顶层及嵌套 `error.code`，响应头含 `X-OctaFuse-Error-Code`、`Retry-After: 30`，在业务鉴权前拒绝，不调上游、不写业务日志／扣费／RPM。它不代表手动维护；失败时按[更新指引](../../operators/deployment/cloudflare-update.md)检查原任务，不能反复重发或清零保护。 |
| `gateway.route_resolution_failed` | 502 | 选路查询抛错原文 | 网关读库 / 解析路由失败。可有限次重试；持续出现查运维 |
| `gateway.upstream_request_failed` | 502 | `Upstream request failed: …` | 出站 fetch 建连类失败（DNS / TLS / 网络）。等响应头超时不在此列，见 `upstream.timeout`。可换供应商故障转移已发生时，这是最后一次失败；可短退避重试 |
| `gateway.internal_error` | 500 | `Internal gateway error` | 网关未捕获内部异常兜底响应。记录请求时间、方法和路径，联系运维排查网关异常日志 |

---

## `circuit.*`

| code | HTTP | Body | 调用方建议 |
|------|------|------|------------|
| `circuit.sensitive_content` | 429 | 嵌套；`Retry-After` | 用户+模型因上游敏感内容熔断。改提示词后再试；到期前不要原样重放 |
| `circuit.client_error` | 400 | 嵌套；`message` 为上次上游 400 回放 | **仅** chat / messages / Gemini。改参数后再发。Images / Audio **不会**走这条短路 |
| `circuit.upstream_capacity_exhausted` | 429 | 嵌套；`Retry-After` | 候选供应商全部熔断，零上游调用。等冷却后重试 |

---

## `upstream.*`

只出现在**已经打过上游**的非 2xx。除供应商故障脱敏（`upstream.provider_unavailable`）外，Body 保持供应商形状；统一分类写入 `X-OctaFuse-Error-Code` 响应头。

| code | 典型 HTTP | 判定要点 | 调用方建议 |
|------|-----------|----------|------------|
| `upstream.content_filter` | 400 | 跨 `400/403/422/451` 命中风控规则并归一为 **HTTP 400** | 改内容；不要原样重试 |
| `upstream.context_length_exceeded` | 400 / 413 / 422 | 命中上下文 / Token 超限规则 | 压缩上下文或减少输入长度后重试；默认不触发用户熔断 |
| `upstream.invalid_request` | 400 或其他未单列的 4xx | 其余客户端错误 | 按上游原文改参 |
| `upstream.not_found` | 404 | 上游资源 / 模型不存在 | 核对路由上的 `provider_model_name`，不是网关模型 ID |
| `upstream.auth_failed` | 503（脱敏） | **内部码**（仅日志与 P1 告警）：上游拒认供应商 Key | 对外改写为 HTTP 503 + `upstream.provider_unavailable` |
| `upstream.quota_exhausted` | 503（脱敏） | **内部码**（仅日志与 P1 告警）：上游余额或配额耗尽 | 对外改写为 HTTP 503 + `upstream.provider_unavailable` |
| `upstream.provider_unavailable` | 503 | 供应商自身鉴权或余额故障且 failover 耗尽后的**对外脱敏码**，按入口协议（OpenAI / Anthropic / Gemini）输出脱敏 JSON Body | 供应商通道暂不可用，可退避重试或联系平台运维 |
| `upstream.rate_limited` | 429 | 上游限流 | 网关可能已换供应商；仍失败则退避重试 |
| `upstream.overloaded` | 529 / 503 | 上游算力临时过载拥塞 | 网关已尝试 failover；仍失败可退避重试 |
| `upstream.timeout` | 408 / 504 / 524 | 上游或边缘超时类（含流式等响应头超时、首事件超时） | 可退避重试；长请求检查超时配置 |
| `upstream.server_error` | 5xx（非 504/524/过载） | 上游服务错误 | 可退避重试 |

---

## `responses.*`

| code | HTTP | 典型 `error` | 调用方建议 |
|------|------|----------------|------------|
| `responses.state_route_unavailable` | 409 | `previous_response_id cannot be routed: …` | 多上游目标时无法保证回到同一上游。去掉 `previous_response_id`，或把该模型放到单一上游目标的路由池 |
| `responses.unsupported_state_operation` | — | （枚举已占位，当前路由未返回） | 不要依赖；若出现视为协议能力未开通 |

---

## 同一 HTTP、不同 code

| HTTP | 可能的 code |
|------|-------------|
| 400 | `gateway.invalid_json`、`gateway.missing_model`、`gateway.invalid_request`、`circuit.client_error`、`upstream.invalid_request`、`upstream.context_length_exceeded`、`upstream.content_filter` |
| 401 | `gateway.auth_failed` |
| 403 | `gateway.budget_exceeded`、`gateway.scope_denied` |
| 404 | `gateway.model_not_found`、`gateway.no_route`、`upstream.not_found` |
| 409 | `responses.state_route_unavailable` |
| 426 | `gateway.invalid_request`（实时入口需要 WebSocket） |
| 429 | `gateway.rate_limited`、`circuit.sensitive_content`、`circuit.upstream_capacity_exhausted`、`upstream.rate_limited` |
| 499 | `client.cancelled`，客户端取消且尚未返回成功响应。已开始的流保留原 HTTP 状态，请求日志记为 `cancelled`。详见[流式计费](../reference/streaming-billing.md) |
| 500 | `gateway.internal_error` |
| 502 | `gateway.route_resolution_failed`、`gateway.upstream_request_failed`、以及上游 502 透传时的 `upstream.server_error` |
| 503 | `gateway.maintenance`、`gateway.updating`、`upstream.provider_unavailable`、以及上游 503 透传时的 `upstream.server_error` / `upstream.overloaded` |
| 504 | `upstream.timeout`（含等响应头超时） |

## 维护

- 新增 / 重命名 code：先改 `GatewayErrorCode`，再改本文与 [api/README.md](./README.md) 的摘要。
- 不要把上游供应商私有 `error.code` 写进本清单；上游值只存在透传 body 里。
- 管理后台与智能体工具本地 4xx/5xx 若尚未走 `gatewayErrorJson`，不要假装它们已有本表 code。
