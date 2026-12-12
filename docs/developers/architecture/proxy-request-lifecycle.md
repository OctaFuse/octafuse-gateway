# Proxy 请求处理逻辑

本文档描述 **octafuse-gateway** `packages/proxy` 在收到一次 AI 推理请求后，从 HTTP 入口到上游供应商调用、故障转移（Failover）、异步记账的完整处理路径。

**适用路由**（文本入口共用 `runProxyPipeline`，差异只在 spec；调度内核仍是 `failoverDispatch`）：

| 入口 | 协议 | 路由文件 |
|------|------|----------|
| `POST /v1/chat/completions` | OpenAI | `packages/proxy/src/routes/v1/chat.ts` |
| `POST /v1/responses` | OpenAI Responses | `packages/proxy/src/routes/v1/responses.ts` |
| `POST /v1/messages` | Anthropic | `packages/proxy/src/routes/v1/messages.ts` |
| `POST /v1beta/models/{model}:generateContent` 等 | Gemini | `packages/proxy/src/routes/v1/gemini.ts` |

图与音频入口复用流水线的选路与策略计算，计费仍走各自模块。适配器与驱动的边界见 [adapters-and-drivers.md](./adapters-and-drivers.md)。

**相关文档**：

- 异常处理与可配置策略矩阵：[error-handling-matrix.md](./error-handling-matrix.md)
- 运行时状态与配置列概览：[runtime-data.md](./runtime-data.md) § 路由调度运行时状态
- 路由拓扑：[route-topology.md](./route-topology.md)
- 路由策略详解：[../reference/route-strategies.md](../reference/route-strategies.md)
- 用户 API 故障转移摘要：[供应商故障转移](../api/user.md#提供商故障转移)（目标章节标题暂为历史「提供商」）
- 流式计费与 usage 解析：[../reference/streaming-billing.md](../reference/streaming-billing.md)

---

## 1. 入口与组件

```mermaid
flowchart TB
  subgraph entry [HTTP 入口]
    app["createProxyApp (app.ts)"]
    auth["requireApiKey (middleware/auth.ts)"]
    route["协议路由 chat / messages / responses / gemini / images / audio"]
  end

  subgraph preDispatch [调度前]
    pipeline["runProxyPipeline / loadProxyRouteSurface"]
    model["resolveModelRouting"]
    surface["resolveRoutesForSurface"]
    budget["用户 budget 校验"]
    sensitive["敏感内容熔断检查"]
    strategy["resolveRouteStrategyPlan"]
  end

  subgraph dispatch [供应商调度]
    failover["failoverDispatch"]
    planner["buildRouteAttemptPlan"]
    strategies["route-strategies/*"]
    breaker["provider-circuit-breaker"]
  end

  subgraph upstream [上游]
    driver["openai / anthropic / gemini driver"]
    provider["供应商 API"]
  end

  subgraph post [响应后]
    usage["usagePromise → describeOutcome → buildAccountingEvent → sink"]
  end

  app --> auth --> route --> pipeline
  pipeline --> model --> budget --> surface --> sensitive --> strategy --> failover
  failover --> planner
  planner --> strategies
  planner --> breaker
  failover --> driver --> provider
  driver --> usage
```

| 组件 | 文件 | 职责 |
|------|------|------|
| App 装配 | `packages/proxy/src/app.ts` | Hono 应用、路由挂载、注入 `repositories` |
| 鉴权 | `middleware/auth.ts` → `services/api-key-auth.ts` | 提取 sk、校验用户 API Key、懒重置预算周期 |
| 文本入口流水线 | `services/proxy-pipeline.ts` | Chat / Messages / Responses / Gemini 共用：模型解析、预算、选路、策略、熔断、usage 兜底；记账为 `describeOutcome` → `buildAccountingEvent` → `sink.flush` |
| 模型与请求入口路由 | `resolve-model-route-group.ts`、`model-router.ts` | 解析 `model` / `:route_group`，按 request protocol / operation 查精确或通配请求入口（Request Surface），再读取路由池（Route Pool）的上游目标（Upstream Target）、JOIN 供应商（单键 `api_key`） |
| 策略解析 | `route-strategies/index.ts` → `resolveRouteStrategyPlan` | 先解析路由池 → capability rule → protocol rule → model → global → `hash_affinity` 的 base，再叠加 `tier_strategies[priority]` |
| 代理入口 | `services/proxy.ts` | 三协议（及 Images / Audio）统一调用 `failoverDispatch` |
| 故障转移 | `services/failover-dispatch.ts` | 结合 `CIRCUIT_BREAKER_POLICY.failover.rules[code]`（开关与 `max_switches` 最多切换上限）编排 attempt、逐供应商打上游、熔断与 429 全忙 |
| 调度计划 | `services/route-attempt-planner.ts` | `buildRouteAttemptPlan`：priority 硬序 + 层内策略排序 + 跳过熔断供应商 |
| 供应商熔断 | `services/provider-circuit-breaker.ts` | 由 `CIRCUIT_BREAKER_POLICY.provider` 配置双作用域：**整站 (`provider`)**（401/402/403）与 **单模型 (`provider_model`，即 `provider + model`)**（429 限流 / 529 过载 / 普通 5xx / 可选超时） |
| 失败分类 | `services/upstream-error-normalizer.ts` | 按 HTTP 状态码分桶优先 + 桶内结构化码与精准模式细分，驱动 Failover、熔断、脱敏/归一与告警 |
| User+model 熔断 | `services/user-model-circuit-*.ts` | 按 `(userId, modelId, errorCode)` 独立计数，支持 `CIRCUIT_BREAKER_POLICY.user_model` 配置、普通 400 默认 `60s` 内 `3` 次触发与 `context_length_exceeded` 默认关闭 |
| 错误码 | `services/gateway-error-codes.ts` / `gateway-error-response.ts` | `gateway.*` / `circuit.*` / `upstream.*` + `X-OctaFuse-Error-Code` |
| 用量记账 | `services/accounting/*`、`services/usage-tracker.ts` | 纯函数合成可序列化 `AccountingEvent`（含稳定 `requestLogId`）；默认 sink 直接 `recordUsage` 写 `api_key_request_logs`，按[额度拆分规则](./user-keys-data-model.md#周期额度与永久额度)结算 |

> **客户端约定**：非 2xx 时以响应头 **`X-OctaFuse-Error-Code`**（及网关自造错误 body 顶层 / 嵌套 `code`）为**分类权威**；`error` / `error.message` 仍保留人类可读原文（上游透传或固定英文短句）。集成方应优先按该 code 分类，再回退英文文案。完整清单见 [error-codes.md](../api/error-codes.md)。

> **已移除**：供应商 key pool、旧 `models.sticky_config`、网关侧 RPM/TPM/并发软限流（`limit_config`）。一个供应商 = 一把 `api_key` + `status`。跨请求供应商粘性（Provider sticky）见路由池配置与 `route_pool_sticky_bindings`。

---

## 2. 请求生命周期（逐步）

以下以 `POST /v1/chat/completions` 为例；`/v1/responses`、`/v1/messages`、Gemini、Images、Audio 在「协议过滤」与 driver 处不同，调度内核一致。

### 2.1 鉴权与解析

1. **`requireApiKey`**：从 `Authorization: Bearer sk-...`、`x-api-key` 或 query `key` 提取密钥；`authenticateApiKey` 查库并注入 `c.set('apiKey')`（含 `userId`、`budgetMax`、`budgetSpent`、`walletGranted`、`walletSpent` 等）。若 Key 或用户配置了 `rate_limit.rpm`，先消耗 Key 窗口再消耗用户合计窗口（两层都是从当前时刻回溯 60 秒）；超限返回 **429** `gateway.rate_limited`。`GET /v1/me` 与 `GET /v1/models` 两层都不计入。
2. **解析 JSON body**：非法 JSON → **400**；缺少 `model` → **400**。
3. **`resolveModelRouting`**：支持 `baseModelId` 或 `baseModelId:route_group`；模型不存在 → **404**。
4. **用户额度**：`hasPositiveTotalBalance(budgetMax, budgetSpent, walletGranted, walletSpent)` 为假 → **403**。`budgetMax == null` 表示周期不限额；否则看周期剩余 + 永久余额。**`budgetMax=0` 且 wallet 仍有余额时允许请求**（勿用旧式 `budgetSpent >= budgetMax`，`0 >= 0` 会误杀）。
5. **请求入口 / 路由池查询**：
   - `resolveRoutesForSurface` 按 `modelId + routeGroup + requestProtocol + requestOperation` 查精确请求入口，未命中时回退 `request_operation='*'`
   - 请求入口命中后按 `route_pool_id` 读取 active 上游目标；滚动升级期间若 0016 尚不可用，临时回退旧的 model / group 路径
   - `resolveRouteResultsFromRows` → `RouteResult[]`（携带请求入口 / 路由池 / 上游目标、operation、`providerApiKey`、`routePriority`、`routeWeight`；**供应商 disabled / 无 api_key 的行会被跳过**）
   - 无匹配请求入口、路由池或上游目标 → **404** `No available route`（`gateway.no_route`，没有可用路由）
6. **协议 / adapter 过滤**：`isRouteAdapterCompatible` 按注册表校验请求入口与上游目标。`passthrough` 仅允许同协议、同 operation；转换 adapter 必须精确匹配注册表声明的 request / upstream 映射。无匹配 → **404** `No available route`。
7. **`resolveRouteStrategyPlan`**：解析 base（`route_pools.strategy` → `models.route_policy` → `system_config.ROUTE_STRATEGY`）以及 `route_pools.tier_strategies`；编排时每层优先用 tier override（见 [route-strategies.md](../reference/route-strategies.md)）。
8. **Adapter / Driver 出站**：文本透传入口使用对应协议 driver；Images / Audio 由 `dispatch-table.ts` 按 adapter 选择转换 driver。各 driver 再按 capability 调用 `resolveUpstreamEndpoint`；Gemini 鉴权与 `alt=sse` 仍由 `prepareGeminiUpstreamFetch` 处理。

### 2.2 User+model 熔断（调度前，可配置）

规则由 `system_config.CIRCUIT_BREAKER_POLICY.user_model` 控制（默认开启；可通过 Admin `/gateway/config` 按错误类型调整规则或切换预设）。各错误类型独立计时与退避：

- **`maybeBlockUserModelCircuit`**：查 `userId + baseModelId` 下各已启用错误码槽位。
  - **敏感内容 (`upstream.content_filter`)** 短路 → **429** `circuit.sensitive_content` + `Retry-After`（默认 1 次触发）
  - **普通 400 (`upstream.invalid_request`)** 短路 → **400** `circuit.client_error`（默认 **60s 窗口内连续 3 次**触发，回放原文，无 `Retry-After`；**images / audio 默认排除**）
  - **上下文超限 (`upstream.context_length_exceeded`)** → **默认关闭熔断**，允许 Agent 自动压缩上下文重试
- 默认递增退避：**20s → 1min → 3min → 5min → 10min**（支持后台自定义）
- **2xx** → `markUserModelSuccess` 清零该 user+model 下全部槽位

**敏感内容识别**（`sensitive-content-detector.ts`）：优先提取多厂商 JSON 结构化风控码（如 OpenAI `content_policy_violation`、Azure `ResponsibleAIPolicyViolation`、DashScope `DataInspectionFailed`、火山 `SensitiveContentDetected`、智谱 `1301`、MiniMax `1026/1027`、Gemini `PROHIBITED_CONTENT`），再匹配精准中英文安全拦截文案（已移除宽泛词 `moderation`，防止参数报错误判）。完整规则表见 [error-handling-matrix.md](./error-handling-matrix.md)。

### 2.3 供应商调度与上游调用

**`proxyChatCompletions` → `failoverDispatch`**：

1. 再次按 `expectedProtocol` 过滤 routes。
2. 无可用 route → **404** `No available route`（`gateway.no_route`，没有可用路由）。
3. **`buildRouteAttemptPlan`**：按 priority 分层 → 层内策略排序 → 跳过熔断中的供应商（见 §3）。
4. **`plan.attempts.length === 0`**（全部熔断）→ **429** `circuit.upstream_capacity_exhausted` + `Retry-After`（**零上游调用**）。
5. **逐 attempt 执行**（受 `CIRCUIT_BREAKER_POLICY.failover.rules[code]` 按异常独立控制开关与 `max_switches` 最多切换上限；`0` 表示不限，被同站熔断跳过不消耗切换次数）：
   - **循环开头复查** `getProviderCircuitRemainingMs(route.providerId, now, route.providerModelName)`：本次请求内刚被整站或单模型熔断的同上游目标直接跳过
   - 调用协议 driver（`fetch` 上游）
   - **成功 (2xx)**：`markProviderSuccess(route.providerId, now, route.providerModelName)` → 返回响应
   - **fetch 异常（建连类：DNS / TLS / 连接被拒）**：记 502 → 若开启 `failover.rules['gateway.upstream_request_failed'].enabled` 且未超出该错误的 `max_switches` 则**换下一供应商**（**不**写跨请求熔断），否则立即返回
   - **等响应头超时**（流式，`STREAM_HEADERS_TIMEOUT_MS`）：driver 抛 `UpstreamHeadersTimeoutError`，`failoverDispatch` 合成 **504** 后与其他非 2xx 同路径处理，归为 **`upstream.timeout`**（与首事件超时合成的 524 同类）：按 `failover.rules['upstream.timeout']` 决定是否换供应商并消耗其 `max_switches`，按 `provider.rules['upstream.timeout']` 决定是否熔断，请求日志 `failure_kind=upstream.timeout`
   - **客户端取消**。文本流断开后停止切换候选，按[取消时机和计费策略](../reference/streaming-billing.md#客户端取消与计费)结束本次请求。独立发生的上游故障按[错误处理矩阵](./error-handling-matrix.md)记录。
   - **非 2xx**：`normalizeUpstreamError`（按 HTTP 状态码分桶优先）：
     - 先按策略写入 `markProviderFailure`（写入 `provider` 整站或 `provider_model` 单模型作用域——即使该错误未开启或耗尽故障转移，熔断保护仍独立生效）
     - 再按策略决定是否 Failover：全部 11 类上游/网络/客户端错误均依 `failover.enabled && failover.rules[internalCode].enabled` 与同错误 `max_switches` 判定（上游故障与建连默认切且不限次数、404 与用户侧风控/400/上下文超限默认不切，均可在后台统一调整）；Images abort 的合成 504 始终 `fail_immediately` → 不重试直接返回
6. 全部 attempt 失败 → 若最后一次为 `upstream.auth_failed` / `upstream.quota_exhausted`，`materializeNonOkResponse` 按入口协议对外脱敏返回 **503**（`upstream.provider_unavailable`）；风控响应（400/403/422/451）统一归一为 **400**（`upstream.content_filter`）；其余返回最后一次上游响应。

### 2.4 响应与异步记账

1. **`materializeNonOkResponse`**：非 2xx 时物化 body 供日志与敏感内容检测。
2. **`usagePromise`** 与 **5min 超时** race：流结束解析 token；超时记 `incomplete`。
3. **`describeOutcome`**：按协议解读 usage 是否完整、错误文案、上游 request id 与额外字段（如 Gemini `gemini_wire_action`）。
4. **`buildAccountingEvent`**：纯函数合成可序列化记账事件，并在此生成 `requestLogId`（写库语义不变）。
5. **`scheduleBackgroundWork` → `sink.flush`**：默认 sink 直接 `recordUsage`，写 `api_key_request_logs`，按[额度拆分规则](./user-keys-data-model.md#周期额度与永久额度)结算；失败时可选 webhook 告警。图 / 音频入口尚未走该接缝。

```mermaid
sequenceDiagram
  participant C as Client
  participant R as ProtocolRoute
  participant F as failoverDispatch
  participant S as buildRouteAttemptPlan
  participant U as Upstream

  C->>R: POST /v1/chat/completions
  R->>R: auth, model, budget, 请求入口/路由池, strategy
  R->>R: sensitive circuit check
  R->>F: proxyChatCompletions(affinityKey, strategy)
  F->>S: buildRouteAttemptPlan
  alt attempts empty
    F-->>C: 429 upstream_capacity_exhausted
  end
  loop each RouteAttempt
    F->>U: dispatch (fetch)
    alt 2xx
      F->>F: markProviderSuccess
      F-->>C: response + stream
    else non-2xx
      F->>F: markProviderFailure (if failureKind)
      alt failover enabled & within max_switches
        F->>F: continue next candidate
      else fail_immediately
        F-->>C: upstream error / abort
      end
    end
  end
  R->>R: sink.flush / recordUsage (background)
```

---

## 3. 路由调度决策顺序

`buildRouteAttemptPlan`（`route-attempt-planner.ts`）是 **priority 分层、层内策略、供应商熔断** 的交汇点。

### 3.1 排序规则

1. 按 **`model_routes.priority` 降序**分成优先级层（数字越大越先试）。
2. **同层（同 priority）** 内调用当前策略（`hash_affinity` / `weighted_random` / `weight_priority` / `weighted_round_robin`）排序；策略使用 `model_routes.weight`（默认 1）。
3. 对每个候选：若 **`getProviderCircuitRemainingMs(providerId, now, providerModelName) > 0`**（整站或单模型任一命中）→ 跳过，记录最早恢复时间。
4. 高优先级层全部试完（或跳过）后，才进入下一层。

策略语义、affinityKey / tierKey、六级解析见 [route-strategies.md](../reference/route-strategies.md)。

### 3.2 供应商熔断策略（可配置）

规则由 `system_config.CIRCUIT_BREAKER_POLICY.provider` 控制，支持 **`provider`（整站）** 与 **`provider_model`（单模型）** 两种作用域：

| 统一错误码 | 触发 | 默认作用域 | 默认阈值与冷却 |
|---|---|---|---|
| `upstream.rate_limited` | 上游 **429** | `provider_model` | 1 次；优先 `Retry-After`（封顶 15min），否则 **5s→15s→30s→60s** |
| `upstream.quota_exhausted` | **402** / 欠费码 | `provider` | 1 次；固定 **5min** + P1 告警 |
| `upstream.auth_failed` | **401** / 非风控 **403** | `provider` | 1 次；固定 **5min** + P1 告警 |
| `upstream.overloaded` | **529** / 503 overloaded | `provider_model` | 连续 **2** 次 → **15s→30s→60s** |
| `upstream.server_error` | 普通 **5xx** | `provider_model` | 连续 **3** 次 → **10s→30s** |
| `upstream.timeout` | **408 / 504 / 524** | `provider_model` | **默认关闭**（可后台开启，建议阈值 5 次 → 30s） |

- `fetch` 抛错：仅同次请求内故障转移，不写入跨请求熔断。
- **成功 (2xx)** → `markProviderSuccess`，清零对应 `provider` 与 `provider_model` 失败计数。
- Admin `/gateway/config` 支持随时调整规则或通过 `reset_epoch` 30 秒内热清空所有内存熔断态。

### 3.3 粘性 / 限流说明

- 默认策略 **`hash_affinity`**（加权 Rendezvous hash）在同用户 + 模型 + group + 协议下给出稳定首选供应商，以利于上游 prompt cache。
- 可选 **供应商粘性**（路由池级）：成功后跨请求绑定上游目标（共享 DB）；有效时可跨 priority 优先尝试；见 [route-strategies.md](../reference/route-strategies.md)「供应商粘性」。
- **无**网关侧 TPM/并发软限流；旧 `limit_config` 已移除。Key / 用户 `rate_limit.rpm` 为鉴权后进程内存窗口（见 [user-keys-data-model.md](./user-keys-data-model.md)）。供应商限额仍由上游 429 与熔断间接体现。

> **调试台除外**：管理后台（Admin）的 **`playground-service`** 直连单条 route 打上游，**不经过** `failoverDispatch`，因此无故障转移 / 策略排序；生产代理服务（Proxy）路径才生效。

---

## 4. 场景分支表

### 4.1 调度前短路（不打上游）

| 场景 | HTTP | 响应要点 | 是否记账 |
|------|------|----------|----------|
| 非法 JSON | 400 | `Invalid JSON body` | 否 |
| 缺少 model | 400 | `Missing model` | 否 |
| Images edits 非 multipart Content-Type | 400 | `Unsupported Content-Type for /v1/images/edits…`（结构化 warn 日志） | 否 |
| Images edits multipart 非法 | 400 | `Invalid multipart body` | 否 |
| 模型不存在 | 404 | `Model not found` | 否 |
| 用户 budget 耗尽 | 403 | `Budget exceeded` | 否 |
| Key / 用户 RPM 超限 | 429 | `gateway.rate_limited` + `Retry-After` | 否 |
| 无匹配请求入口 / 活跃路由池上游目标 | 404 | `No available route`（`gateway.no_route`） | 否 |
| 无协议 / adapter 匹配上游目标或无可用供应商 | 404 | `No available route`（`gateway.no_route`） | 否 |
| 敏感内容熔断中 | 429 | `circuit.sensitive_content` + `Retry-After`（退避档位与普通 400 相同） | 是（error） |
| 上游 400 客户端错误熔断中 | 400 | `circuit.client_error`（回放原文）；**images / audio 不短路此 reason** | 是（error） |
| 全部供应商熔断 | 429 | `circuit.upstream_capacity_exhausted` + `Retry-After` | 否 |

### 4.2 调度后 / 上游交互

| 场景 | 行为 | 客户端最终看到 |
|------|------|----------------|
| 首个 attempt 2xx | 成功返回 | 上游 2xx + stream |
| 上游 429 | 按 `provider + model` 单模型熔断，换下一 route | 若后续成功 → 2xx；全失败 → 最后上游 429（显式账单码如 `insufficient_quota`/`1113` 走 402/欠费链路） |
| 上游普通 5xx | 按 `provider + model` 单模型累计；连续 3 次后 10s 熔断，换供应商 | 最后上游 5xx 或后续成功 |
| 上游 401/402/403（非风控） | 按 `provider` 整站 5min 熔断 + P1 告警，换供应商 | 若后续成功 → 2xx；全失败 → 按入口协议脱敏 **503**（`upstream.provider_unavailable`） |
| 上游风控（400/403/422/451） | 默认 `fail_immediately`（可在后台异常策略调整）+ user+model 单次熔断 | 状态归一为 **400**（`upstream.content_filter`）+ 原文透传 |
| 上游 400（上下文超限） | 默认 `fail_immediately`；**默认关闭 user+model 熔断**（可后台开启） | 透传 400；响应头 `upstream.context_length_exceeded` |
| 上游 400（其他） | 默认 `fail_immediately`；chat/messages/gemini 默认 **`60s` 内连续 3 次**触发 `client_error`；**images/audio 不记 `client_error`** | 透传 400；响应头 `upstream.invalid_request` |
| 上游 404 等 | 默认 **fail_immediately**（404 可在后台开启故障转移） | 直接透传该 4xx |
| fetch 建连错误 / 408 / 504 / 524 / 等响应头超时 | 默认同次换供应商；建连错误不跨请求熔断；超时类（含等响应头超时）默认不熔断，可在异常策略开启 | 全失败时最后 502 或上游响应 |
| Images 客户端取消 / Gateway 超时 | 合成 504，**禁止**故障转移 | 504 |
| 流式 usage 绝对兜底未就绪 | **不**触发供应商熔断 | 2xx 仍返回；日志 `incomplete`。在兜底窗口内持续吐 chunk 的长思考会等到流结束再记账；尚未吐包时最多等首包超时（默认 2 分钟），已吐 chunk 后按空闲超时收口（默认 90s，`error_message=Stream idle timeout`）。响应头 / 首包 / 空闲时长优先由后台「路由与超时」（`UPSTREAM_TIMEOUT_POLICY`）热配置，环境变量兜底；`USAGE_SAFETY_TIMEOUT_MS` 仅环境变量/默认，见 [streaming-billing.md](../reference/streaming-billing.md) |

### 4.3 两类 429 的区别

| 来源 | 含义 | Body 特征 |
|------|------|-----------|
| **网关生成** | Key / 用户 RPM 超限 | `code: gateway.rate_limited` + `Retry-After`，**未调用上游** |
| **网关生成** | 调度阶段无任何可试供应商 | `code: circuit.upstream_capacity_exhausted`，**未调用上游** |
| **上游返回** | 某供应商被上游限流 | 换供应商重试；全失败则**透传最后上游 429** |

---

## 5. 状态与一致性

Proxy **无后台定时轮询任务，Admin 也不直接调用 Proxy**：系统配置通过共享 `system_config` 表 + 请求驱动的**进程内 TTL 懒刷新**自然收敛（详表、直查键与并发边界见 [system-config.md](../reference/system-config.md)）。以下状态均为**单实例进程内存**（Workers 上各 isolate 独立）：

| 状态 | 作用域 / 缓存周期 | Workers 多 isolate |
|------|--------|-------------------|
| 供应商熔断 | `per providerId`（整站）或 `per providerId + providerModelName`（单模型） | 各 isolate 独立 → **软限制** |
| Round-robin 计数 | per `tierKey` | 同上 |
| User+model 熔断 | `per userId + modelId + errorCode` | 同上 |
| `MAINTENANCE_MODE` 缓存 | 全局，TTL **5s**（DB 异常 fail-open） | 各 isolate 独立缓存 |
| `CIRCUIT_BREAKER_POLICY` / `ALERT_WEBHOOK_POLICY` / `UPSTREAM_TIMEOUT_POLICY` 缓存 | 全局，TTL **30s**（含 `inFlight` 并发去重与 5s DB 异常退避） | 各 isolate 独立缓存 |
| `ROUTE_STRATEGY` / `USER_CHARGED_COST_FACTOR_MODE` 缓存 | 全局，TTL **30s** | 各 isolate 独立缓存 |
| `public-models` 公开目录缓存 | 全局模型列表聚合，TTL **45s**（含并发合并） | 各 isolate 独立缓存 |

**主要配置来源**（迁移 **0015 / 0016**，三库同语义）：

| 列 / 键 | 含义 |
|---------|------|
| `providers.api_key` / `providers.status` | 单键；`active` \| `disabled` |
| `model_surfaces` / `route_pools` | 请求入口映射与故障转移池；路由池可设策略 |
| `model_routes.priority` / `weight` | 优先级层（DESC）+ 层内权重（默认 1） |
| `model_routes.route_pool_id` / `upstream_operation` / `adapter` | 上游目标所属路由池、上游 operation 与转换方式 |
| `models.route_policy` | 可选 per-model / per-capability 策略覆盖 |
| `system_config.*` | 全局系统配置（`ROUTE_STRATEGY`、`CIRCUIT_BREAKER_POLICY`、`ALERT_WEBHOOK_POLICY`、`UPSTREAM_TIMEOUT_POLICY`、`USER_CHARGED_COST_FACTOR_MODE`、`MAINTENANCE_MODE` 等），全量清单见 [system-config.md](../reference/system-config.md) |

---

## 6. 可观测性与日志

### 6.1 关键日志（Proxy stdout）

| 日志片段 | 含义 |
|----------|------|
| `calling provider ... providerId=... target=...` | 开始一次上游尝试。`candidate=i/n` 是本次计划中的序号 |
| `provider non-OK, trying next candidate ...` | 可重试的 HTTP 失败，后面还有候选。含状态、`kind`、错误摘要、下一个供应商和上游目标 |
| `provider non-OK, no remaining candidate ...` | 同上，但是最后一个候选 |
| `fetch failed, trying next candidate ...` / `fetch failed, failover disabled by policy ...` | 网络或 `fetch` 异常。`circuit=none`，不写跨请求熔断；策略禁用或耗尽切换时终止重试 |
| `provider auth or quota issue, trying next provider ...` | 401/402/403。同一行带上游错误摘要，不再另打一条 `non-OK` |
| `provider cooling down mid-request, skipping ...` | 本请求里刚熔断的供应商，后续目标不再打。含 `remainingMs` |
| `recordUsage failed ...` | 后台记账失败 |

故障转移行里的 `kind` 为统一内部错误码（如 `upstream.rate_limited`、`upstream.auth_failed`、`upstream.quota_exhausted`、`upstream.overloaded`、`upstream.server_error`、`upstream.timeout` 等），或 `fetch` 异常分支的 `timeout` / `fetch`。`circuit=open:<cooldownMs>` 表示这次失败打开或延长了熔断；`circuit=closed` 表示记了失败但阈值窗口还没打开；`circuit=none` 表示这次不写熔断。`reason` 是上游错误体里的一行摘要，网络失败时是异常信息。

同一次请求的各次尝试也写入请求日志 `timing_metadata.attempts`：`target_id`、`status`、`error`、`failure_kind`。成功的那次 `selected=true`，`error` 仍为空。

### 6.2 用量日志字段

成功或失败后均异步写入 `api_key_request_logs`，含：

- `provider_key_id` / `provider_key_label` / `provider_key_fingerprint`：**现为** `providers.id` / `providers.name` / `fingerprint(api_key)`（列名历史兼容）
- `route_group`、`request_protocol`、`upstream_protocol`
- `status`：`success` / `error` / `incomplete` / `cancelled`
- `metered_cost` / `charged_cost` 等（见 streaming-billing 文档）

### 6.3 错误告警 Webhook（可配置）

代理服务在 `status = error` 且用量写入成功后，读取 `system_config.ALERT_WEBHOOK_POLICY`，按统一错误码决定是否发送企业微信/飞书 Webhook 告警、使用何种优先级（P1/P2/P3），并在 `dedup_window_seconds` 窗口内对同类 `(errorCode, providerId, modelId)` 告警去重防刷屏。可在 Admin **`/gateway/config`** →「错误告警」Tab 直接调整。

---

## 7. 代码索引（快速跳转）

```
packages/proxy/src/
├── app.ts                          # 路由挂载
├── middleware/auth.ts              # requireApiKey
├── routes/v1/
│   ├── chat.ts                     # OpenAI 主链路模板
│   ├── messages.ts                 # Anthropic
│   ├── gemini.ts                   # Gemini
│   ├── images.ts / audio.ts        # Images / Audio
└── services/
    ├── proxy.ts                    # → failoverDispatch
    ├── failover-dispatch.ts        # 调度执行、429 全忙
    ├── route-attempt-planner.ts    # buildRouteAttemptPlan
    ├── route-strategies/           # hash_affinity / weighted_random / weight_priority / weighted_round_robin
    ├── provider-circuit-breaker.ts
    ├── user-model-circuit-breaker.ts / user-model-circuit-route.ts
    ├── gateway-error-codes.ts / gateway-error-response.ts / upstream-error-code.ts
    ├── upstream-error-normalizer.ts
    └── usage-tracker.ts
```

单测契约见 `packages/proxy/src/services/*.test.ts`（`failover-dispatch.test.ts`、`user-model-circuit-breaker.test.ts`、`gateway-error-response.test.ts`、`route-attempt-planner.test.ts` 等）。
