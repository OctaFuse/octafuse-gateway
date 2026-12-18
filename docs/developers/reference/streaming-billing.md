# 流式 Chat 计费与取消（当前实现）

Proxy（`@octafuse/proxy`）从文本流的 SSE 事件中解析用量，写入 `api_key_request_logs` 并按[周期额度与永久额度](../architecture/user-keys-data-model.md#周期额度与永久额度)结算。Responses 的用量通常来自终态事件（`response.completed` / `response.incomplete`），包含推理和缓存用量。断开后的行为见[客户端取消与计费](#客户端取消与计费)。

本文描述 Chat / Messages / Gemini 的流式 token 计费。Images、Audio 与 Agent Tools 分别使用 image token / 按张、audio token / 按时长、固定按次计费，见 [用户 API](../api/user.md) 与 [文生图模型说明](./image-models.md)。

Chat、Responses、Messages 和 Gemini 均支持 `data:` 后省略空格，或将同一 JSON 对象分到多行 `data:` 中。为兼容省略空行分隔符的渠道，单行完整 JSON 在行结束时即处理，多行对象在事件结束或流结束时合并解析。

Anthropic Messages 在 `message_start.message.usage` 到达时保存首份用量。后续 `message_delta.usage` 按字段更新累计值，缺失或为 `null` 的字段沿用上次记录，明确返回的 `0` 会覆盖旧值。`raw_usage` 保存合并后的用量快照。若上游中断或断连等待到期，只按已上报的输入、缓存和输出用量结算，不根据已转发的文字估算。只收到首帧用量就结束时记为 `incomplete`，客户端已断开则记为 `cancelled`。

## 架构示意

```mermaid
flowchart LR
  subgraph client [客户端]
    Agent[downstream_AI_client]
  end
  subgraph gateway [Gateway]
    Chat[chat_route]
    Pump[pump_parse_usage]
    DB[(api_key_request_logs_users)]
  end
  subgraph upstream [上游]
    Provider[Provider_API]
  end
  Agent -->|"POST_stream"| Chat
  Chat --> Pump
  Pump -->|fetch_stream| Provider
  Provider -->|"SSE"| Pump
  Pump -->|"forward"| Agent
  Pump -->|"usage_落库"| DB
```

客户端断开时，`TransformStream` 的 `flush()` 可能不会执行。每条流独立解码 UTF-8，避免并发请求之间的分块互相干扰。代理主动读取上游流，使 `usagePromise` 的完成不依赖下游正常关闭。

## 状态与扣费

```mermaid
flowchart LR
  subgraph status [api_key_request_logs.status]
    success[success]
    cancelled[cancelled]
    incomplete[incomplete]
    error[error]
  end
  subgraph billing [用户扣费]
    maybe[charged_cost_gt_0]
    no[no_charge]
  end
  success --> maybe
  cancelled --> maybe
  cancelled --> no
  incomplete --> maybe
  error --> no
```

- `success`：流正常结束。
- `cancelled` 表示客户端断开。是否扣费取决于[取消时机和策略](#客户端取消与计费)。
- `incomplete`：流结束、空闲超时或记账兜底后仍无完整收口。`error_message` 区分 `Stream idle timeout`（网关按空闲阈值掐流）、`Stream ended before usage available`（未获取用量）、`Stream ended before final usage available`（Anthropic 流结束时只有首帧用量，按已知用量结算）、`Stream usage timeout (no usage within limit)`（无用量）与 `Stream usage timeout (partial usage recorded)`（按已解析的部分用量结算）。
- `error` 表示请求失败，按错误结束的请求不扣减周期或永久额度。
- 扣费：`status !== 'error'` 且 `charged_cost > 0`。金额公式：目录 `models.pricing_profile` 按 `input_tokens` 选档后，再乘模型官方时段倍率得到官方当刻价（`standard_cost`）；路由侧用户计费 / 供应成本 = 官方当刻价 × 有效期内的 `provider_factor`（供应商倍率，缺省及有效期外为 `1`，`schedule.provider` 与用户/成本侧共用 `schedule.mode`）× 该侧路由有效倍率。`standard_cost` 不乘 `provider_factor`。无路由 `schedule.mode`（存量）时该侧有效倍率 = 基础倍率 × 命中窗 factor（未命中为 1）；`mode: "override"` 时命中窗用窗口 factor，未命中用基础倍率。若 `users.charged_cost_factors` 命中该目录模型与本次 route group（具体分组，其次 `"*"`，数字覆盖全部分组），再按 `system_config.USER_CHARGED_COST_FACTOR_MODE` 与路由 Charged 有效倍率合成最终 `charged_cost`（六位四舍五入）：默认 **`multiply`** 为路由用户计费 × 用户倍率；**`min`** 取两者较小值。供应成本与官方当刻价不变；该分组未命中不改金额。模型与路由分时时段都在请求进入 Gateway 时锁定（业务时区下的 `HH:mm` 与可选 ISO 星期），长流式请求跨越边界不会切换倍率；该时刻写入 `pricing_audit` 的目录时段与路由时段（`evaluated_at_utc`、`local_weekday`）。嵌套 `price_override.metered` / `charged` tiers **忽略**。`pricing_audit` 新写入为 v6（supplier / user_charge 的 `effective_factor` 已含供应商倍率，并带 `provider_factor` 快照；另可带 `catalog_schedule`、`user_charged_factor`、`user_charged_factor_route_group`、`user_charged_factor_mode`、`combined_charged_factor`；用户未命中时 factor 为 `null`；v4 / v5 历史行仍可解析）。上线官方分时之前的日志 `standard_cost` 仍是裸目录价，不做回补。详见 `packages/proxy/src/services/usage-tracker.ts` 与 `packages/core/src/db/pricing-schedule.ts`。

## 配置项与优先级

上游超时按 **5 类模型能力**（LLM 流式 / 生图 / ASR / TTS / Embedding）统一配置，生效优先级：

1. **`system_config.UPSTREAM_TIMEOUT_POLICY`**（推荐）：通过 Admin **`/gateway/config`** →「**路由与超时**」热配置，Proxy 每 **30s** 内存缓存刷新生效，无需重启或改环境变量；
2. **部署环境变量**：Node/Docker 读进程 env，Cloudflare Worker 读 wrangler `vars` / Dashboard Variables；
3. **代码默认值**：未设或非法时回退下表默认。

> `USAGE_SAFETY_TIMEOUT_MS` 为内部记账 Promise 防泄漏兜底，仅保留代码默认 / 环境变量覆盖，不在 Admin UI 暴露。断连策略单独保存在 `CLIENT_ABORT_POLICY`，没有环境变量兜底。

| 常量 / 字段 / 环境变量 | 默认 | 含义 |
|------|--------|------|
| `CLIENT_ABORT_POLICY.drain_timeout_ms` | 90 秒 | 断开后继续读取上游的总时长上限，可设为 1 至 600 整秒。响应头、首事件与转发阶段共用一次计时 |
| `stream_headers_timeout_ms` / `STREAM_HEADERS_TIMEOUT_MS` | 60s | 流式请求发出后等待**上游响应头**的上限。超时合成 504，归为 `upstream.timeout`：按「异常策略」里该码的故障转移规则同次换下一个候选并消耗其 `max_switches`（默认不写跨请求熔断，可在后台按单模型开启），尝试记 `failure_kind=upstream.timeout`，全部候选失败时返回 504（`upstream.timeout`）。头到之前客户端断开的处理见下方 `CLIENT_ABORT_POLICY.before_first_event`。最后一个候选至少等满 `STREAM_FIRST_CHUNK_TIMEOUT_MS`（部分上游出首个 token 才回响应头）。只管到响应头为止，不影响之后的流；非流式请求不受限 |
| `stream_first_chunk_timeout_ms` / `STREAM_FIRST_CHUNK_TIMEOUT_MS` | 2 min | 收到 2xx 响应头后等待**首个带内容 SSE 事件**的上限。后面还有备用候选时，先内部预读；超时判 524 并 failover 换候选后重新计时（覆盖 Chat Completions、Responses、Anthropic Messages、Gemini 流式；Images / Audio / Realtime / Tools 不走预读）。最后一个候选默认跳过预读，选择 `cancel` 时仍预读。跳过预读时，直接转发流并在流内用该上限兜底，超时则掐流。`:` 注释心跳和空行不算事件，也不会重置预算 |
| `stream_idle_timeout_ms` / `STREAM_IDLE_TIMEOUT_MS` | 90s | **已出过内容之后**两次带内容的 SSE 事件之间的空闲上限；超时则 cancel 上游，写入 `usage.stream_error=Stream idle timeout`，请求日志 `incomplete`。纯心跳不续命 |
| `CLIENT_ABORT_POLICY.before_first_event` | `drain` | 首事件前继续等待用量（`drain`）或立即取消（`cancel`）。管理后台「异常策略」（Exception Policy）→「用户与请求」（Client & Request）→「客户端取消（499）」（Client cancellation (499)），保存后 30 秒内生效 |
| `USAGE_SAFETY_TIMEOUT_MS`（仅代码/env） | 10 min | 等待用量的兜底窗口。Chat、Responses、Messages 和 Gemini 文本流每次收到有效 SSE 内容都会续期；注释心跳与空行不续期。其他请求仍使用固定窗口 |
| `image_timeout_ms` / `IMAGE_TIMEOUT_MS` | `600000`（10 min） | 生图 / 图像编辑上游等待上限 |
| `asr_timeout_ms` / `ASR_TIMEOUT_MS` | `120000`（2 min） | 语音识别（ASR）单次 HTTP 请求上限 |
| `tts_timeout_ms` / `TTS_TIMEOUT_MS` | `120000`（2 min） | 语音合成（TTS）等待首包 / 非流式响应上限 |
| `embedding_timeout_ms` / `EMBEDDING_TIMEOUT_MS` | `60000`（60s） | 向量模型（Embedding）单次 JSON 请求上限 |

**Workers**：`scheduleBackgroundWork` 内用 `ExecutionContext.waitUntil` 跑 `recordUsage`。**Node**：无 ExecutionContext 时退化为 detached Promise，语义仍是先响应、后台记账。

## Wrangler 配置

在 **`packages/proxy/wrangler.base.jsonc`**（生成后的 `wrangler.jsonc`）中启用请求取消信号（与断连检测配合）：

```jsonc
"compatibility_flags": ["nodejs_compat", "enable_request_signal"],
```

## 主要代码位置

| 文件 | 说明 |
|------|------|
| `packages/proxy/src/services/egress/openai-driver.ts` | OpenAI SSE：pump + drain + 空闲超时 |
| `packages/proxy/src/services/egress/openai-responses-driver.ts` | OpenAI Responses 流式 |
| `packages/proxy/src/services/egress/anthropic-driver.ts` | Anthropic 流式 |
| `packages/proxy/src/services/egress/gemini-driver.ts` | Gemini 流式 |
| `packages/proxy/src/services/egress/stream-idle-timeout.ts` | SSE 进展判定及空闲计时 |
| `packages/proxy/src/services/egress/stream-disconnect.ts` | 跨阶段共享断开后的等待期限 |
| `packages/core/src/lib/upstream-timeout-policy.ts` | `UPSTREAM_TIMEOUT_POLICY` Schema、校验与 30s 缓存 |
| `packages/proxy/src/services/upstream-timeout-env.ts` | 按 5 类模型能力解析上游超时（`UPSTREAM_TIMEOUT_POLICY` > 环境变量 > 代码默认） |
| `packages/proxy/src/services/stream-timeout-env.ts` | 文本流式超时兼容导出（转调 `upstream-timeout-env.ts`） |
| `packages/proxy/src/services/stream-first-event-timeout.ts` | 首个 SSE 事件预读与 524 故障转移（复用 `stream_first_chunk_timeout_ms`）；`cancel` 策略下断连即取消上游 |
| `packages/proxy/src/services/egress/upstream-fetch-timeout.ts` | 等响应头超时、`clientAbortSignalFor`（按策略决定是否把客户端信号绑到上游请求） |
| `packages/proxy/src/services/proxy.ts` | 组装路由与 `requestSignal` |
| `packages/proxy/src/routes/v1/chat.ts` 等 | 传入 signal、`cancelled` 状态 |
| `packages/proxy/src/services/usage-tracker.ts` | `recordUsage` |
| `packages/proxy/wrangler.base.jsonc` → 生成的 `wrangler.jsonc` | `enable_request_signal` |

## 限制与排查日志

- 上游在 drain 窗口内仍可能不发含 usage 的 chunk → 取消后 token 仍可能为 0。
- 部分请求仅出现 “Network connection lost” 而无 signal → 依赖写失败、空闲超时或安全超时。
- **静默思考 vs 持续吐 token**：首个带内容的事件到达前最多等 2 分钟（可用 `STREAM_FIRST_CHUNK_TIMEOUT_MS` 覆盖）；一旦开始出内容，间隔超过 90s 才掐流（`STREAM_IDLE_TIMEOUT_MS`）。只要有效进展的间隔小于记账兜底窗口，流的总时长超过该窗口也会等到结束再记账。若兜底先触发，只结算当时的用量快照，迟到的用量不会再次扣费。
- 排查心跳导致的超时差异时，先区分注释与具名事件，见[首事件判定与兼容边界](#首事件判定与兼容边界)。
- **故障转移**：等待响应头超时返回 504，首事件预读超时返回 524。有可切换候选时按 `upstream.timeout` 规则重新尝试。最后一个候选的响应头超时至少等于首包预算。选择 `cancel` 时即使只有一个候选，也要预读首事件后才发送成功响应。
- **多候选会累加等待**：每个被放弃的候选最多耗掉「响应头 + 首包」两段阈值，网关不设跨候选的总时限。候选很多时，客户端读超时应留出余量。
- **524 / 响应头超时默认不写跨请求熔断**：默认情况下，同一个慢上游在下一次请求仍会排在原位，每次最多多等一个首包阈值（可在后台「异常策略」为 `upstream.timeout` 按单模型开启熔断）。
- **首包预读 524 覆盖四个文本流式入口**（Chat Completions、Responses、Anthropic Messages、Gemini `streamGenerateContent`）。Images / Audio / Realtime / Tools 假 2xx 不会走该预读开关。

## 客户端取消与计费

以下规则适用于文本 SSE 流。按客户端断开时上游所处的阶段判断，界面是否已显示文字不能作为依据。

| 断开时机 | `drain`（默认） | `cancel` |
| --- | --- | --- |
| 等待响应头或尚无首事件 | 限时继续读取，按获取的用量计费 | 立即中止上游，用户不付费，网关承担上游可能已收取的费用 |
| 首事件后 | 限时继续读取，按获取的用量计费 | 同 `drain` |

- **断连等待上限**：客户端取消或下游写入失败时启动独立计时器。到期会取消正在进行的读取，不会再等满一个空闲周期。正常的响应头、首事件、空闲和记账安全超时仍独立生效，可能更早结束等待。
- 取消后不再切换候选。尚未返回成功响应且没有可用结果时按 499（`client.cancelled`）结束。已开始的流保留原状态。请求日志记为 `cancelled`，取消本身不触发熔断或错误告警。独立发生的上游超时仍记录为 `upstream.timeout`，并按供应商策略计算熔断。

### 首事件判定与兼容边界

**首事件与首个可见文字。** 上游发出初始化事件时可能已产生输入费用，因此取消策略允许在文字出现前进入计费阶段。当前预读和空闲计时共用 `createSseProgressScanner`，遇到非空、非注释行的首个字节就视为有进展，无需等待完整事件。空行和 `: keep-alive` 不算，`event: message_start` 和 `event: ping` 都算。若渠道在业务开始前持续发送具名心跳，应结合真实报文重新评估取消、首包超时和故障转移的影响。

**成功响应返回 JSON。** 普通非流式请求不受上述策略影响。若实际发给上游的请求仍为 `stream: true`，但 OpenAI 兼容的 Chat Completions 驱动收到 2xx 的 `application/json`，当前沿用非流式正文解析。暂时保留这一兼容路径。若出现实际渠道案例，需分别核对断开时的日志、等待期限和用量，不能直接套用 SSE 表格。非 2xx 错误另见[错误处理矩阵](../architecture/error-handling-matrix.md)。

### 用模拟器验证客户端断开

后台「模拟器」（Simulator）从浏览器直接调用真实代理服务，点「停止」会中止浏览器里的 `fetch`，对代理服务就是一次真实的客户端断开，可以直接验证本节行为：

1. 选一个流式 LLM 模型（请求体保持 `stream: true`），用一个首个 token 较慢的上游（长思考模型最合适，可把「上游超时配置」里的响应头 / 首包阈值调大以免先超时）。
2. 使用能延迟首个有效 SSE 事件的上游，在事件到达前点「停止」。不要仅凭界面是否出现文字来判断阶段。
3. 在请求日志中检查 `cancelled` 状态。`drain` 按等待期限内获取的用量计费，`cancel` 用量为零。断开后不应再尝试其他候选。
4. 在已收到正文后点「停止」，两种模式均按限时获取的用量计费。
5. 把等待上限设为 1 秒，使用发送首事件后保持静默的上游。断开后应在约 1 秒内结束读取。验证完恢复原配置。

日志关键词：`client disconnected, draining upstream`、`stream idle timeout`、`first SSE event timeout`、`recordUsage`、`status=cancelled`、`error_message=Stream idle timeout`。
