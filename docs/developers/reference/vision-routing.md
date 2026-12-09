# 视觉路由（图片请求）

聚合路由模型（一个模型挂多条上游路由）收到携带图片的请求时，网关按系统配置 `AUTO_VISION_MODE` 决定分派方式。本文档说明三种模式的行为、判定规则与计费口径。

## 配置

- 配置键：`system_config.AUTO_VISION_MODE`
- 管理后台：「系统配置 → 路由」页的视觉模式单选组（四语言文案）
- 取值：`route_filter`（默认）/ `two_stage` / `off`
- 代理侧 30 秒缓存（`@octafuse/core/lib/auto-vision-mode`），修改后最多 30 秒生效
- 管理 API 校验：仅接受上述三个值或空字符串（空 = 回落默认 `route_filter`）

## 生效范围

仅对**聚合路由模型**生效（`allRoutes.length > 1`）。单一上游模型的请求不受视觉路由影响——客户端选了什么模型就打什么上游。

## 模式行为

### route_filter（默认）

带图请求只在具备视觉能力的上游路由中选择：

- 无可用视觉路由 → 返回 `400`，错误码 `gateway.no_vision_route`，**不降级**到纯文本路由。
- 视觉路由内部仍按既有路由策略（权重 / 轮询 / 粘性等）分派。

### two_stage

两段式调度（`packages/proxy/src/services/two-stage-dispatch.ts`）：

1. **视觉阶段**：从全部路由中筛出视觉路由，用**原始请求体**（保留图片块与多轮上下文）调用视觉模型，强制 `stream: false` 等待完整分析结果。
2. **文本阶段**：移除图片块，把视觉分析文本注入最后一条用户消息（Responses API 则追加 user item），调用文本模型；`stream` 保留客户端原始设置。
3. 视觉阶段失败（非 2xx）→ 直接透传该错误响应；视觉模型返回空分析 → `502` `vision_error`。
4. 前置校验：无视觉路由时与 `route_filter` 相同，返回 `400` `gateway.no_vision_route`。

### off

不做任何特殊处理，带图请求在全部路由中正常分派（可能分给纯文本模型，由上游自行报错）。

## 视觉能力判定

按**上游模型名**推断，不查库（`route-selection.ts` 的 `upstreamModelLooksVision`）：

- 排除词优先：`text` / `chat` / `instruct` / `coder` / `code`（词边界）、`embedding`、`whisper` / `tts` / `speech`，命中直接判否。
- 视觉模式：`vision` / `vl` / `gemma` / `claude` / `gemini` / `gpt-4o` / `omni` / `minicpm-v` / `internvl` / `llava` / `pixtral`（不区分大小写）。

命名不在此列的视觉模型（如自部署冷门模型）会被判为纯文本——此时 `route_filter` / `two_stage` 模式下带图请求会报 `no_vision_route`。

## 图片检测

覆盖三种上游协议的请求体形态（`request-image-detect.ts`）：

| 协议 | 位置 | 块类型 |
| --- | --- | --- |
| OpenAI Chat Completions | `messages[].content[]` | `image_url` |
| Anthropic Messages | `messages[].content[]` | `image` |
| OpenAI Responses | `input[].content[]` | `input_image` / `image_url` |

## 计费

- `two_stage` 模式：视觉 + 文本两阶段 token **合并**计入同一条请求日志（`usage` 各字段相加；`raw_usage` 为 `{"vision": ..., "text": ...}` 两阶段快照）。成本按请求日志所属模型的价格档案计算，不单独按视觉模型价格拆分。
- 视觉阶段失败时，已产生的视觉 token 仍计入该条日志。
- 路由级 / 用户级计费系数、熔断等其余记账行为与单阶段请求一致。

## 相关文件

- `packages/core/src/lib/auto-vision-mode.ts` — 配置读取与校验
- `packages/proxy/src/services/request-image-detect.ts` — 图片检测 / 提取 / 移除
- `packages/proxy/src/services/two-stage-dispatch.ts` — 两段式调度与 usage 合并
- `packages/proxy/src/services/route-selection.ts` — 视觉能力判定与路由过滤
- `packages/proxy/src/services/proxy-pipeline.ts` — 管线接入点（路由解析之后、failover 分派之前）