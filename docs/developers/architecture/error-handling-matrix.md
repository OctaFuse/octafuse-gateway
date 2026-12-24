# Proxy 异常处理、熔断与告警策略矩阵

本文档是 **OctaFuse Gateway (`packages/proxy` + `packages/core`)** 异常处理机制的权威维护手册，定义**上游异常分类 → Failover 故障转移 → 可配置双层熔断 → 客户端返回契约 → 可配置 Webhook 告警**的完整规则。

每次新增供应商适配、风控规则或调整默认熔断/告警策略时，必须同步更新本文档与对应单测。

**相关文档与源码**：
- 错误码定义：[`packages/core/src/lib/gateway-error-codes.ts`](../../../packages/core/src/lib/gateway-error-codes.ts)
- 统一异常规范化器：[`packages/proxy/src/services/upstream-error-normalizer.ts`](../../../packages/proxy/src/services/upstream-error-normalizer.ts)
- 风控与结构化特征检测：[`packages/proxy/src/services/sensitive-content-detector.ts`](../../../packages/proxy/src/services/sensitive-content-detector.ts)
- 熔断策略配置 Schema：[`packages/core/src/lib/circuit-breaker-policy.ts`](../../../packages/core/src/lib/circuit-breaker-policy.ts)
- 告警策略配置 Schema：[`packages/core/src/lib/alert-webhook-policy.ts`](../../../packages/core/src/lib/alert-webhook-policy.ts)
- 对外错误码契约：[error-codes.md](../api/error-codes.md)
- Proxy 请求生命周期：[proxy-request-lifecycle.md](./proxy-request-lifecycle.md)
- 系统配置与热生效机制：[system-config.md](../reference/system-config.md)

---

## 1. 核心架构与数据流

所有上游非 2xx 错误均由单一事实来源 **`normalizeUpstreamError`** 进行规范化，产出唯一的内部分类码（`internalCode`）和对外表现（`clientCode` / `clientStatus` / `sanitizeClientBody`）：

```mermaid
flowchart LR
  U["上游 HTTP 非 2xx / Fetch 异常 / 厂商业务码"]
  N["normalizeUpstreamError<br/>(HTTP 状态码分桶优先 + 桶内结构化码与精准规则)"]
  F["Failover 决策<br/>(CIRCUIT_BREAKER_POLICY.failover)"]
  PB["上游通道熔断<br/>(CIRCUIT_BREAKER_POLICY.provider)"]
  UB["User+Model 熔断<br/>(CIRCUIT_BREAKER_POLICY.user_model)"]
  M["materializeNonOkResponse<br/>(保留 gateway.*/circuit.* 头，或应用脱敏/归一)"]
  A["记账 & Webhook 告警<br/>(ALERT_WEBHOOK_POLICY + 去重窗口)"]

  U --> N
  N --> F
  N --> PB
  N --> UB
  N --> M --> A
```

**关键设计原则**：
1. **不覆盖网关自造头**：若响应已自带 `X-OctaFuse-Error-Code`（如 `gateway.*` / `circuit.*` / `responses.*`），`withUpstreamErrorCodeHeader` 保持原状态码、Body 与头不变。
2. **区分内部错误和客户端响应**。`materializeNonOkResponse` 保留读取到的原始错误文本供内部摘要使用，另行生成客户端响应。上游鉴权失败对外可表现为 `503 upstream.provider_unavailable`，告警仍按 `upstream.auth_failed` 匹配。
3. **客户端取消**：`client.cancelled`（499）不触发重试、熔断或错误告警。若继续读取用量期间发生真实的上游故障，仍记录供应商尝试并应用其熔断规则。参见[流式计费](../reference/streaming-billing.md)。
4. **策略全热更新**：熔断与告警规则均保存在 `system_config` 表中，Proxy 进程内 30 秒 TTL 缓存热加载，无需重启服务或变更数据库结构。

---

### 故障转移次数

同一请求内，按归一化错误码分别统计实际切换次数。故障转移总开关和对应规则都开启时，`max_switches` 为 `0` 表示不限次数。首次尝试和跳过已熔断的候选都不计数。

例如，超时最多切换一次，限流允许切换。A 超时后切到 B，B 返回 429 后切到 C。若 C 再次超时，即使还有 D，也已用完超时次数。熔断保护和[粘性解绑](../reference/route-strategies.md)仍各自判断。

## 2. 上游异常统一归类矩阵（`upstream.*`）

`normalizeUpstreamError` 采用**HTTP 状态码分桶优先、桶内结构化错误码优先**的判定模型：
- **纯语义状态码**（`401`、`402`、`404`、`408/504/524`、`413`、`451`、`529`）直接按状态码分桶，不依赖模糊文本猜想；
- **混杂状态码**（`400/422`、`403`、`429`、`5xx`）仅在桶内允许的有限语义出口间做窄化细分：
  - **`429` 保护**：只认明确账单/余额耗尽结构化码或强特征（`insufficient_quota`、`credit_balance_exhausted`、`enforced_spend_limit_reached`、`1113`、`insufficient balance` 等），禁用宽松文案匹配并排除 Gemini `429 RESOURCE_EXHAUSTED` 常规限流误伤；
  - **`403` 桶**：先查明确风控与欠费/封停（如 `Arrearage`、`AccountOverdueError`），其余统一归 `upstream.auth_failed`；
  - **`400/422` 桶**：依次细分风控 → 欠费 → 上下文超限（含限流文案 veto 保护） → 普通参数错误。
- **按入口协议塑形脱敏 `503`**：当 `upstream.auth_failed` / `upstream.quota_exhausted` 耗尽 Failover 时，根据入口协议（`openai` / `anthropic` / `gemini`）分别返回各原生 SDK 可识别的 `503` JSON 错误体，并统一附带 `X-OctaFuse-Error-Code: upstream.provider_unavailable`。

| 统一内部错误码 (`internalCode`) | 典型上游原始特征（多供应商归一） | 根因归类 | 对外返回给调用方（HTTP / Header / Body） | 是否 Failover | 默认熔断策略（可配置） | 默认告警（可配置） |
|---|---|---|---|---|---|---|
| **`upstream.content_filter`** | `451` 直判；或 `400/403/422` 命中 `content_policy_violation`、`content_filter`、`moderation_blocked`、`ResponsibleAIPolicyViolation`、`DataInspectionFailed`、`SensitiveContentDetected`、`PROHIBITED_CONTENT`、`IMAGE_SAFETY`、`1301`、`1026`、`1027` 及精准安全提示文案 | 输入或生成内容命中上游合规/安全风控 | **HTTP 归一为 `400`**<br>Header: `upstream.content_filter`<br>Body: 原样透传上游原文 | **默认否**（可按需配置开关） | **User+Model 熔断**（默认开）<br>阈值：1 次<br>退避：`20s→60s→180s→300s→600s`<br>短路返回：`429 circuit.sensitive_content` | 默认 **关** (P3) |
| **`upstream.quota_exhausted`** | `402` 直判；`429` 命中明确账单码（`insufficient_quota`、`credit_balance_exhausted`、`enforced_spend_limit_reached`、`billing_hard_limit_reached`、`1113`、`insufficient balance` 等）；或 `400/403/422` 命中 `Arrearage`、`AccountOverdueError`、`1008`、`exceeded your current quota` | 供应商账户欠费、余额或配额耗尽（运维侧故障） | Failover 耗尽后脱敏：<br>**HTTP `503`**<br>Header: `upstream.provider_unavailable`<br>Body: 按入口协议（OpenAI / Anthropic / Gemini）生成脱敏 JSON（隐藏欠费细节） | **默认是**（可配置开关与最多切换次数） | **Provider 熔断**（默认开）<br>作用域：`provider`（当前供应商）<br>阈值：1 次，固定冷却 `300s` | 默认 **开** (**P1**) |
| **`upstream.context_length_exceeded`** | `413` 直判；或 `400/422` 命中 `context_length_exceeded`、`string_above_max_length`、`1261`、`prompt is too long`、`maximum context length`、`too many tokens`、`max message tokens`（火山）、`input length should be [`（百炼）、`too long for requested model`、`tokens > N maximum` 等（带限流文案 veto） | 请求上下文 Token 超出模型上限 | 保留上游 `400/413/422`<br>Header: `upstream.context_length_exceeded`<br>Body: 原样透传 | **默认否**（可按需配置开关） | **User+Model 熔断默认关闭**<br>（允许 Agent 压缩上下文后立即重试） | 默认 **关** (P3) |
| **`upstream.timeout`** | `408`、`504`、`524`（含 MiniMax `1001→504`、首包预读超时合成 `524`、等响应头超时合成 `504`） | 上游处理超时或边缘节点超时 | 保留 `408/504/524`<br>Header: `upstream.timeout`<br>Body: 原样透传 | **默认是**（可在后台按错误码开关） | **Provider 熔断默认关闭**<br>开启时建议：`provider_model`，阈值 5 次 → `30s` | 默认 **开** (**P1**) |
| **`upstream.overloaded`** | `529` 直判（Anthropic `overloaded_error`）；或 `500/503` 含 `overloaded` / `server is busy` / `capacity` | 上游算力临时拥塞过载 | 保留 `529/503`<br>Header: `upstream.overloaded`<br>Body: 原样透传 | **默认是**（可配置开关与最多切换次数） | **Provider 熔断**（默认开）<br>作用域：`provider_model`<br>阈值：2 次，退避 `15s→30s→60s` | 默认 **开** (P2) |
| **`upstream.rate_limited`** | 其余 `429`（含 Gemini `RESOURCE_EXHAUSTED`、MiniMax `1002/1039`、ElevenLabs `too_many_concurrent_requests`/`system_busy`） | 供应商侧 RPM/TPM/并发限流 | 保留 `429`<br>Header: `upstream.rate_limited`<br>Body: 原样透传 | **默认是**（可配置开关与最多切换次数） | **Provider 熔断**（默认开）<br>作用域：`provider_model`<br>优先 `Retry-After`（封顶 `900s`），否则 `5s→15s→30s→60s` | 默认 **开** (P2) |
| **`upstream.auth_failed`** | `401` 直判；或非风控/非欠费的 `403`（含 MiniMax `1004/2049`） | 供应商 API Key 失效、吊销或权限不足（运维侧故障） | Failover 耗尽后脱敏：<br>**HTTP `503`**<br>Header: `upstream.provider_unavailable`<br>Body: 按入口协议（OpenAI / Anthropic / Gemini）生成脱敏 JSON（不误导客户端） | **默认是**（可配置开关与最多切换次数） | **Provider 熔断**（默认开）<br>作用域：`provider`（当前供应商）<br>阈值：1 次，固定冷却 `300s` | 默认 **开** (**P1**) |
| **`upstream.not_found`** | `404` | 上游模型名或端点路径不存在 | 保留 `404`<br>Header: `upstream.not_found`<br>Body: 原样透传 | **默认否**（可在后台按需开启切换） | 不熔断 | 默认 **开** (P2) |
| **`upstream.server_error`** | 其余 `5xx`（`500`/`502`/`503`） | 上游服务内部错误 | 保留原 `5xx`<br>Header: `upstream.server_error`<br>Body: 原样透传 | **默认是**（可配置开关与最多切换次数） | **Provider 熔断**（默认开）<br>作用域：`provider_model`<br>阈值：3 次，退避 `10s→30s` | 默认 **开** (P2) |
| **`upstream.invalid_request`** | 其余 `4xx`（`400`/`422` 等） | 客户端请求参数或结构非法 | 保留原 `4xx`<br>Header: `upstream.invalid_request`<br>Body: 原样透传 | **默认否**（可按需配置开关） | **User+Model 熔断**（默认开，`status===400` 触发）<br>阈值：**60s 内连续 3 次**<br>排除：`images` / `audio`<br>退避：`20s→60s→180s→300s→600s` | 默认 **关** (P3) |

---

## 3. 网关自造与熔断短路错误表（`gateway.*` / `circuit.*` / `responses.*`）

下表的优先级是规则默认值。只有进入[告警处理](#告警触发与去重)的请求才会应用这些规则。

| 统一错误码 | 触发场景 | HTTP | Body 形状 | 默认告警（可配置） |
|---|---|---|---|---|
| `gateway.auth_failed` | 缺少或无效的 Gateway API Key | `401` | `{ error, code }` | 不记请求日志（无告警） |
| `gateway.scope_denied` | `oat_` OAuth 令牌访问非 MCP 模型路径 | `403` | `{ error, code }` | 不记请求日志 |
| `gateway.budget_exceeded` | 用户周期预算 + 永久钱包余额均耗尽 | `403` | `{ error, code }` | 不记请求日志 |
| `gateway.rate_limited` | 命中 Key 或 User RPM 软限流 | `429` + `Retry-After` | `{ error, code }` | 不记请求日志 |
| `gateway.invalid_json` / `missing_model` / `invalid_request` | 入参格式非法（WS 入口非升级请求返回 `426`） | `400` / `426` | `{ error, code }` | 不记请求日志 |
| `gateway.model_not_found` | 模型 ID 不在目录中 | `404` | `{ error, code }` | 不记请求日志 |
| `gateway.no_route` | 模型存在但当前协议/operation/group 无可用路由 | `404` | `{ error, code }` | 默认 **开** (**P1**) |
| `gateway.route_resolution_failed` | 选路查询数据库异常 | `502` | `{ error, code }` | 默认 **开** (**P1**) |
| `gateway.upstream_request_failed` | 出站 `fetch()` 建连类异常（网络/DNS/TLS）且所有候选耗尽。等响应头超时不属于此类，归 `upstream.timeout` | `502` | `{ error, code }` | 默认 **开** (P2)（是否 Failover 可配置） |
| `gateway.maintenance` | 系统维护模式开启 | `503` + `Retry-After` | 按协议自适应 + `code` | 不记请求日志 |
| `gateway.internal_error` | 全局 `app.onError` 捕获的未预期异常 | `500` | `{ error, code }` | 默认 **开** (**P1**) |
| `responses.state_route_unavailable` | 带 `previous_response_id` 时存在多上游目标 | `409` | `{ error, code }` | 不记请求日志 |
| `circuit.sensitive_content` | 命中 User+Model `upstream.content_filter` 熔断窗口 | `429` + `Retry-After` | 嵌套 `{ error: { ... } }` | 默认 **关** (P3)（且短路日志设 `suppress_error_alert=true`） |
| `circuit.client_error` | 命中 User+Model `upstream.invalid_request` 熔断窗口 | `400` | 嵌套 `{ error: { ... } }` | 默认 **关** (P3)（短路日志设 `suppress_error_alert=true`） |
| `circuit.upstream_capacity_exhausted` | 所有候选供应商均处于熔断冷却期（零上游调用） | `429` + `Retry-After` | 嵌套 `{ error: { ... } }` | 规则默认开（P1），调度器对本次短路抑制告警 |

---

## 4. 主流供应商私有错误映射附录

### 4.1 内容安全 / 风控信号

| 供应商 | 常见原始状态码 | 关键结构化字段 / 报错特征 |
|---|---|---|
| **OpenAI** | `400` | `error.code = "content_policy_violation"` / `"moderation_blocked"`；或 `"Your request was rejected as a result of our safety system"` |
| **Azure OpenAI** | `400` | `error.code = "content_filter"`、`error.innererror.code = "ResponsibleAIPolicyViolation"`、`innererror.content_filter_result` |
| **Anthropic** | `400` | `error.type = "invalid_request_error"` + `"Output blocked by content filtering policy"` |
| **Google Gemini / Vertex** | `400` / `200` | `PROHIBITED_CONTENT`、`IMAGE_SAFETY`、`BLOCKLIST`、`SPII`、`HARM_CATEGORY_*` |
| **阿里云百炼 (DashScope)** | `400` | `code = "DataInspectionFailed"` / `"InternalError.Algo.DataInspectionFailed"`、`InputTextSensitiveContentDetected` |
| **火山方舟 / 豆包 (Volcengine)** | `400` | `error.code = "SensitiveContentDetected"` / `"InputTextSensitiveContentDetected"` / `"OutputTextSensitiveContentDetected"` / `"InputImageSensitiveContentDetected"` |
| **智谱 (Zhipu GLM)** | `400` | `error.code = "1301"` 或 `"系统检测到输入或生成内容可能包含不安全或敏感内容"` |
| **MiniMax** | 原生 `200` → 网关改写 `400` | `base_resp.status_code = 1026`（输入敏感）/ `1027`（输出敏感） |

> **防误杀约束**：风控文本检测禁用宽泛裸词 `moderation`，防止 OpenAI Images 参数错误 `"Invalid value for 'moderation': expected 'auto' or 'low'"` 被误判为风控拦截。

### 4.2 厂商原生前置状态码改写

| 厂商 | 模块 | 改写规则 |
|---|---|---|
| **MiniMax 原生透传** | `packages/core/src/minimax-native.ts` | HTTP 200 业务码：`1002/1039 → 429`、`1004/2049 → 401`、`1008 → 402`、`1026/1027/1042/2013 → 400`、`1001 → 504`、其余非 0 → `502` |
| **ElevenLabs 原生透传** | `packages/core/src/elevenlabs-native.ts` | `detail.status === 'quota_exceeded' → 402`、`too_many_concurrent_requests / system_busy → 429` |

---

## 5. 可配置策略运维指南

均通过 Admin **`/gateway/config`** 配置（底层写入 `system_config` 表），Proxy 按请求懒加载 + 进程内缓存 **30 秒** 热生效（含并发去重与 5 秒异常退避；原理与并发边界见 [system-config.md](../reference/system-config.md)）：

1. **异常策略 (`CIRCUIT_BREAKER_POLICY`)**（入口：`/gateway/config` → **异常策略** Tab）：
   - **异常处理规则**共 12 项，按「用户与请求」（Client & Request）、「连接与路由」（Network & Routing）、「上游错误」（Upstream Errors）排列。第一组只有客户端取消（499），故障转移和熔断固定关闭。第二组包含连接失败和 404。第三组包含风控、普通参数错误、上下文超限及六类供应商错误。后两组共 11 项，可按错误码配置「故障转移 (`failover.rules[code].enabled` + `max_switches` 最多切换次数，默认 `0` 不限)」与「熔断保护（`provider` 上游范围或 `user_model` 用户+模型范围）」；用户侧错误（风控、普通 400、上下文超限）默认关闭故障转移（也可按需放开），网络建连与 404 默认不跨请求熔断。即使停止故障转移或耗尽切换次数，熔断保护仍按各自规则独立生效。
   - **4 套部署预设**：提供「生产高可用（默认）」「严格保护（超时不切换、5xx/建连最多切换 2 次、400 单次熔断、开启超时熔断）」「开发联调（关闭用户侧熔断保护，保留故障转移）」「单通道直连（关闭所有故障转移与熔断保护，透传单上游原始响应与耗时）」。
   - **一键复位 (`reset_epoch`)**：点击「立即重置内存熔断态」仅基于**已保存策略**写入新时间戳（不误保存未提交草稿），各 Proxy 实例在 30 秒内同步清空内存熔断 Map。
   - **作用域区分**：`provider`（当前供应商整站冷却，适合 Key 失效、账户欠费），`provider_model`（仅当前模型冷却，适合聚合商单模型限流/5xx，避免连坐同供应商其他模型）。
2. **错误告警策略 (`ALERT_WEBHOOK_POLICY`)**（入口：`/gateway/config` → **错误告警** Tab）：
   - 按 `gateway.*` / `upstream.*` / `circuit.*` 逐项开关告警与自定义 `P1`/`P2`/`P3` 优先级。
   - 静默时长由 `dedup_window_seconds` 配置，默认 60 秒，设为 `0` 关闭去重。

### 告警触发与去重

1. **检查写入路径**。文本、图像和音频记账成功写库后，仅当最终状态为 `error` 且未设置告警抑制标记时才调用 `fireGatewayErrorWebhooks`。例如首个供应商失败后切换成功，只记录尝试。所有候选都在熔断冷却期时，请求日志记为 `error`，调度器会抑制重复告警。文本入口在选路阶段直接返回的 `gateway.no_route`、`gateway.route_resolution_failed` 未进入上述记账路径。
2. **检查渠道与规则**。至少配置一个企业微信或飞书地址，同时开启总开关和对应规则。优先使用策略支持的内部错误码，缺少可直接匹配的错误码时再按兼容逻辑分类。优先级由命中的规则决定。
3. **检查静默窗口**。同一代理进程或 Worker 实例内，按策略错误码、供应商 ID 和目录模型 ID 去重。同组不同用户共享窗口。窗口到期不会主动补发，下一次同组告警会附带上个窗口的抑制次数。当前实现在发起通知前登记窗口，发送失败也可能处于静默期。通知失败不会回滚已写入的日志。

验证见[文本流水线测试](../../../packages/proxy/src/services/proxy-pipeline.test.ts)和[告警策略测试](../../../packages/proxy/src/services/alert-webhook.test.ts)。
