# DashScope 原生音频接入方案

本文定义 Octafuse Gateway 接入阿里云百炼 DashScope 语音识别（ASR）与语音合成（TTS）的协议边界、路由拓扑和分阶段验收标准。

## 设计原则

1. Provider 的 `OpenAI`、`Anthropic`、`Gemini`、`DashScope` 表示上游协议族，不表示供应商名称。一个阿里云 Provider 可以同时配置 OpenAI 兼容端点与 DashScope 原生端点。
2. Request Surface 表示客户端调用方式，Upstream Target 表示实际上游协议。跨协议调用必须选择显式 adapter，不能由 `passthrough` 隐式猜测。
3. HTTP、SSE 与 WebSocket 的生命周期不同，使用不同 operation 和驱动，不通过修改 URL 假装兼容。
4. 热词、声音复刻和声音设计是 Provider 级资源，不是普通模型推理路由。
5. 上游没有返回真实用量时不估算最终费用；预算预检可以使用明确标记的保守估算。

## 路由能力

### 客户端 Request Surface

| request protocol | operation                                         | 入口                            | 说明                                             |
| ---------------- | ------------------------------------------------- | ------------------------------- | ------------------------------------------------ |
| `openai`         | `audio.transcriptions`                            | `POST /v1/audio/transcriptions` | 文件 ASR，保留现有 OpenAI multipart 契约；异步 filetrans 另填公网 `file_url` |
| `openai`         | `audio.speech`                                    | `POST /v1/audio/speech`         | 一次性或 HTTP 流式 TTS                           |
| `dashscope`      | `audio.transcriptions.multimodal`                 | `POST /dashscope/api/v1/services/aigc/multimodal-generation/generation` | 同步语音识别与音频理解透传，返回原生 JSON |
| `dashscope`      | `audio.transcriptions.realtime.inference` | `GET /dashscope/api-ws/v1/inference` | DashScope 原生实时 ASR（run-task）；客户端事件保持原协议     |
| `dashscope`      | `audio.transcriptions.realtime.session`           | `GET /dashscope/api-ws/v1/realtime?model=` | Qwen3-ASR-Realtime session 透传 |
| `dashscope`      | `audio.speech` / `audio.speech.stream`            | `POST /dashscope/api/v1/services/audio/tts/SpeechSynthesizer` | SpeechSynthesizer 透传。`X-DashScope-SSE: enable` 为流式，响应不改写成 OpenAI 语音事件 |
| `dashscope`      | `audio.speech.multimodal`                         | `POST /dashscope/api/v1/services/aigc/multimodal-generation/generation` | Qwen-TTS / MiniMax 多模态语音透传，按模型类型与同步 ASR、生图共用路径 |
| `dashscope`      | `audio.transcriptions.async`                      | `POST /dashscope/api/v1/services/audio/asr/transcription`，`GET /dashscope/api/v1/tasks/{taskId}?model=` | 异步 filetrans 透传。提交立即返回任务 JSON；查询成功时按结果时长计费，响应仍是任务 JSON |
| `dashscope`      | `audio.speech.realtime.inference`                 | `GET /dashscope/api-ws/v1/inference` | Qwen-Audio-TTS/CosyVoice 原生实时增量 TTS；客户端事件保持原协议 |
| `dashscope`      | `audio.speech.realtime.session`                   | `GET /dashscope/api-ws/v1/realtime?model=` | Qwen-TTS-Realtime session 透传 |

### DashScope Upstream Target

| upstream operation                        | transport              | 适用协议                                                                  |
| ----------------------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `audio.transcriptions.multimodal`         | HTTP                   | Qwen3-ASR、Qwen-Audio 3.0 / 3.1 / 4、Fun-ASR 同步识别与 Qwen-Audio 3.1 音频理解 |
| `audio.transcriptions.async`              | HTTP submit/query      | Fun-ASR、Qwen filetrans、Paraformer 异步文件 ASR                          |
| `audio.transcriptions.realtime.inference` | WebSocket `/inference` | Fun-ASR、Paraformer 的 task 事件协议                                      |
| `audio.transcriptions.realtime.session`   | WebSocket `/realtime`  | Qwen-ASR-Realtime 的 session 事件协议                                     |
| `audio.speech`                            | HTTP                   | SpeechSynthesizer 非流式 TTS                                              |
| `audio.speech.stream`                     | HTTP SSE               | SpeechSynthesizer 流式 TTS                                                |
| `audio.speech.multimodal`                 | HTTP/SSE               | Qwen-TTS、MiniMax 多模态生成接口                                          |
| `audio.speech.realtime.inference`         | WebSocket `/inference` | Qwen-Audio-TTS、CosyVoice、Sambert task 事件协议                          |
| `audio.speech.realtime.session`           | WebSocket `/realtime` | Qwen-TTS-Realtime 的 session 事件协议                                    |

## Adapter

Adapter 是 route target 的必选、可校验能力，不使用字符串兜底：

| adapter                    | request → upstream                                                   |
| -------------------------- | -------------------------------------------------------------------- |
| `passthrough`              | 同协议、同 operation                                                 |
| `dashscope-asr-qwen-file`  | OpenAI multipart ASR → Base64 Data URL → Qwen3-ASR（`content.audio` + `asr_options`） |
| `dashscope-asr-qwen-audio-file` | OpenAI multipart ASR → Qwen-Audio-3.0 / 3.1 flash 或 `qwen-audio-4-asr`（`input_audio` + 必填 `format`，可选 `language_hints`；3.x 结果在 `output`，4 在响应顶层。3.0 与 4 用 `usage.duration` 按秒计费，3.1 另读 `usage.input_tokens` / `output_tokens` 按 token 计费） |
| `dashscope-asr-fun-file`   | OpenAI multipart ASR → Base64 Data URL → Fun-ASR-Realtime 非实时 ASR |
| `dashscope-asr-qwen-file-async` | OpenAI `audio.transcriptions` + 公网 `file_url` → Qwen3 filetrans 异步 submit/poll |
| `dashscope-asr-qwen-audio-file-async` | OpenAI `audio.transcriptions` + 公网 `file_url` → Qwen-Audio filetrans 异步 submit/poll |
| `dashscope-asr-fun-async` | OpenAI `audio.transcriptions` + 公网 `file_url` → Fun-ASR 异步 submit/poll |
| `dashscope-asr-paraformer-async` | OpenAI `audio.transcriptions` + 公网 `file_url` → Paraformer 异步 submit/poll |
| `passthrough`              | DashScope 原生实时 ASR 事件 → DashScope 同名 task/session WebSocket  |
| `dashscope-tts-speech`     | OpenAI speech → CosyVoice SpeechSynthesizer                          |
| `dashscope-tts-qwen-audio` | OpenAI speech → Qwen-Audio 3.0 / 3.1 / 4 SpeechSynthesizer            |
| `dashscope-tts-qwen`       | OpenAI speech → DashScope Qwen-TTS 多模态 TTS                        |
| `dashscope-tts-minimax`    | OpenAI speech → DashScope MiniMax 多模态 TTS                         |
| `passthrough`              | DashScope 原生实时 TTS 事件 → DashScope 同名 task/session WebSocket  |

`qwen-audio-3.1-understanding` 选择「透传 Qwen-Audio」，使用 `audio.transcriptions.multimodal` 的非流式 JSON 入口。按[音频理解 HTTP API](https://help.aliyun.com/zh/model-studio/qwen-audio-understanding-http-api) 在消息中提供文字提示和 `input_audio`，格式写入 `input_audio.format`。结果保留在 `output.choices`，按 `usage.input_tokens` 和 `usage.output_tokens` 计费。Flash 文件转写转换器需要 `output.text`，不适用于该型号。

## Qwen-Audio 4

三个型号沿用现有适配器和端点，不需要改供应商配置。

| 型号 | 适配器 | 说明 |
| ---- | ------ | ---- |
| `qwen-audio-4-asr` | `dashscope-asr-qwen-audio-file` 或「透传 Qwen-Audio」HTTP | 单条音频不超过 5 分钟。没有 4 系列 filetrans，长音频仍用 `qwen-audio-3.1-asr-flash-filetrans` |
| `qwen-audio-4-asr-streaming` | 「透传 Qwen-Audio」实时 inference | run-task 协议，不接 `/realtime` session |
| `qwen-audio-4-tts` | `dashscope-tts-qwen-audio`、「透传 Qwen-Audio」HTTP 或实时 inference 透传 | 按 `usage.characters` 计费。系统音色带 `_v4`，如 `longanhuan_v4` |

录音识别按完整音频时长计费（含静音）。响应里的 `usage.input_tokens` 只统计上下文，不计费，目录价格用 `per_second` 即可。分角色转写在转换入口传表单字段 `parameters={"diarization_enabled":true}`，各句的说话人编号写在 `segments[].speaker`。3.1 的开关名是 `speaker_diarization_enabled`，两者不通用。

`qwen-audio-4-tts` 的 `speech_mode`、`speaker_timbre`、`speaker_prosody`、`duration` 放在上游 `input` 里。转换入口只能在路由请求参数中固定写入（如 `{ "input": { "speech_mode": "similarity" } }`）。需要逐次请求设置时走原生透传。

转换入口未单独映射的官方字段，按 DashScope 结构写在请求体顶层；转写则作为额外表单字段，对象写成 JSON 字符串。网关深度合并后发往上游。语音合成会保留驱动依赖的格式字段，例如 `input.format`。DashScope 语音合成的上游 `input` 是对象，OpenAI 的 `input` 是文本，客户端无法通过额外字段设置 `input.*`。采样率、音量等写在路由请求参数里，或改走原生透传。

Qwen-TTS 的 OpenAI `instructions` 会写入 `input.instructions`，仅 Instruct-Flash 系列生效，路由编辑器不把它列为已知不支持。百炼 MiniMax 语音合成没有对应的自由文本指令；官方情感字段是 `input.voice_setting.emotion`，同样落在 `input` 里，写在路由请求参数中，不能靠 `extra_body`。

```json
{ "input": { "sample_rate": 24000, "volume": 60 } }
```

转写可以把模型文档中的额外参数作为表单字段传入。对象写成 JSON 字符串。

## Provider 端点

`providers.endpoints.dashscope` 保存明确的 HTTP/WSS 端点。Admin 可根据地域与 Workspace ID 生成官方地址，但运行时只读取已保存地址，不自动猜地域或替换域名。

需要覆盖的 capability：

- 文件识别提交与任务查询
- SpeechSynthesizer
- 多模态生成
- `/inference` WebSocket
- `/realtime` WebSocket
- 热词管理
- 音色复刻/设计管理

API Key 继续使用现有 Provider key 存储；Workspace ID 不是密钥，可以保存在端点配置中或直接固化到业务空间专属域名。

默认中国大陆 HTTP base 为 `https://dashscope.aliyuncs.com/api/v1`。只配置 base 时，网关会派生对应的 HTTP 与 `wss://dashscope.aliyuncs.com/api-ws/v1/{inference|realtime}` 地址；使用国际站、专属业务空间或代理时，应在 Provider 中填写实际 base 或逐项覆盖完整端点。

## 配置顺序

1. 新建或编辑供应商账号，启用 `DashScope` 协议，填写 API Key 和 DashScope base；需要专用地址时再展开端点覆盖。
2. 新建网关模型。`Model ID` 是客户端使用的公开名称；模型分类选择 `Audio`，再选择 `Speech to text` 或 `Text to speech`。
3. 在路由中创建对应 Request Surface 和 Target。`Provider model` 必须填写 DashScope 的真实模型名，它与网关 `Model ID` 是两个独立字段。
4. HTTP 文件 ASR 按模型系列选择 adapter：Qwen3 同步用 `dashscope-asr-qwen-file`，filetrans 用 `dashscope-asr-qwen-file-async`；Qwen-Audio 3.0 / 3.1 flash 同步用 `dashscope-asr-qwen-audio-file`，filetrans 用 `dashscope-asr-qwen-audio-file-async`；Fun-ASR 同步用 `dashscope-asr-fun-file`，异步用 `dashscope-asr-fun-async`；Paraformer 异步用 `dashscope-asr-paraformer-async`。3.1 的 streaming 与 message 走 inference WebSocket。Admin 路由弹窗提供 Qwen-Audio 的 ASR 快捷预设。不要把 Audio 3.x 接到 Qwen3 adapter。
5. 原生透传：request/upstream 都选 `dashscope` 和同一个 operation，adapter 选 `passthrough`，并选对应系列。同步 ASR、多模态语音和生图共用多模态生成路径；SpeechSynthesizer、异步 filetrans 和实时 WebSocket 使用各自的公开路径。OpenAI 客户端按系列用 `dashscope-tts-speech`（CosyVoice）、`dashscope-tts-qwen-audio`、`dashscope-tts-qwen`、`dashscope-tts-minimax`，或上面的异步文件转写适配器。

这里不根据模型名前缀自动猜 adapter。选错接口族时应直接暴露 DashScope 的错误，避免把配置错误伪装成故障转移。

## 文件与流式数据

- 同步文件 ASR 可以直接发送上游支持的请求体。
- 异步文件 ASR 只接受客户端提供的公网 `file_url`（HTTP(S) 或 OSS）。网关不代为上传文件，也不依赖 R2；缺少 `file_url` 时该 adapter 明确报错，不回退成同步请求。
- TTS 音频和 ASR 大文件不得无界缓冲。HTTP/SSE 音频块使用 `ReadableStream` 转换并向客户端持续写出。
- WebSocket 使用 `fetch(..., { headers: { Upgrade: 'websocket', Authorization: ... } })` 建立带鉴权头的上游连接；下游由 `WebSocketPair` 接入。二进制消息在 `accept()` 前固定为 `arraybuffer`。

实时入口格式如下：

```text
# run-task 协议：不带 model 参数，模型和任务在第一帧 run-task 里
wss://<gateway>/dashscope/api-ws/v1/inference
# Qwen-Realtime session：模型在查询参数里
wss://<gateway>/dashscope/api-ws/v1/realtime?model=<gateway-model>
Authorization: Bearer <gateway-api-key>
```

路径与百炼官方一致（`/dashscope` 之后即官方的 `/api-ws/v1/...`）。内部 operation 不再暴露给客户端：

- inference 入口：`payload.task` 为 `asr` 对应 `audio.transcriptions.realtime.inference`，`tts` 对应 `audio.speech.realtime.inference`；`payload.model` 是网关模型 ID（可带 `:group`）。
- session 入口：由 `model` 的类型（ASR / TTS）决定 operation。

**inference 的延迟连接。** run-task 协议里模型只出现在第一帧，所以 WebSocket 升级无法在升级前选路由。网关先接受下游连接，等到第一帧 `run-task`（10 秒内，缓冲上限 256 帧 / 8 MiB），再解析模型、按路由 failover 连上游，把已缓冲的帧按序回放后开始桥接。升级之后不能再回 HTTP 状态码，所有失败（缺少 `payload.model`、`payload.task` 不支持、模型或路由不存在、上游全部连接失败）都用 DashScope 的 `task-failed` 事件回报，然后以 `1000` 关闭；首帧不是 `run-task`、超时或缓冲溢出以 `1008` 关闭。同一连接上后续 `run-task` 若改了 `payload.model`，只回该任务 `task-failed`，不重连上游。

**过渡期别名。** `/v1/dashscope/realtime?model=&operation=` 仍然可用，供旧版 Agent 过渡；移除条件是用旧路径的 Agent 版本退出流通且外部调用方已迁移。

当前调试台（Playground）与模拟器（Simulator）支持以下项：

- OpenAI `audio.transcriptions` 转换：Qwen-Audio-3.0 flash / Qwen3 / Fun-ASR 同步，以及 filetrans 异步（`file_url`）
- DashScope `audio.transcriptions.multimodal` HTTP 透传
- DashScope `audio.speech`、`audio.speech.stream`、`audio.speech.multimodal` HTTP 透传
- DashScope `audio.transcriptions.async` 提交与任务查询透传
- `audio.transcriptions.realtime.inference`
- `audio.transcriptions.realtime.session`
- `audio.speech.realtime.inference`
- `audio.speech.realtime.session`

Cloudflare Worker 使用 `WebSocketPair`，Node 代理服务与 Node 管理后台运行时使用 `ws` 的 HTTP upgrade 适配器。代理服务路径共用路由、鉴权、初始连接 failover、事件转发和用量记录逻辑；调试台路径不计费、不写请求日志、无 failover。

### 运行时差异（Node 与 Workers）

| 行为 | Cloudflare Workers | Node 代理服务 |
| ---- | ------------------ | ------------- |
| 下游握手缓冲 | `WebSocketPair` 会在 `accept()` 前排队客户端消息；inference 入口立即返回 101，会话在后台等 `run-task` | 握手由 `ws` 先完成，再异步鉴权。升级回调里立刻 `pause()` 底层读，等 `x-octafuse-realtime-upgrade` 后再 `resume()`，避免丢掉立刻发出的 `run-task`；inference 入口的连接监听在 `RealtimeSocket` 里排队，`run-task` 之后再连上游 |
| Close 码 | 客户端不带状态码关闭时仍应记账 | 同左。`1005` / `1006` 等保留码不能写入 Close 帧，网关会规范化为 `1000` 后再转发，并保证用量记录不依赖关闭是否成功 |
| 调试台 | 实时入口可用 | 调试台实时入口同样可用：自定义 Node HTTP 入口拦截 `/api/admin/playground/realtime`，用 `ws` 桥上游（不计费）。本地 `npm run dev:admin:node` 与 Docker `node packages/admin/node-server.mjs` 都走这条路径 |

客户端建议：

1. 鉴权优先 `Authorization: Bearer <USER_API_KEY>`；浏览器无法自定义请求头时再用 `Sec-WebSocket-Protocol`。
2. 等 `task-started` 后再推二进制音频；推送节奏按真实时间约 100ms / 3200 字节（16 kHz / 16 bit / 单声道 PCM）。
3. 停止时发 `finish-task`，等到 `task-finished` 再关套接字，并尽量显式 `close(1000)`。
4. `result-generated` 是句子级修订：未定稿的 `sentence` 整体替换当前句，只有 `sentence_end: true` 才定稿。不要按 `begin_time` 分组拼接。

手工冒烟（需真实供应商 Key 与裸 PCM）：

```bash
GATEWAY_API_KEY=sk-... GATEWAY_REALTIME_PCM=/path/to/speech.pcm \
  npx tsx scripts/smoke/test-dashscope-realtime-asr.ts
```

裸 PCM 须为 `-f s16le -ar 16000 -ac 1`。脚本结束时故意调用不带状态码的 `close()`，用于回归 Node 路径的计费落库。

## 热词与音色资源

热词和音色属于供应商账号，不参与模型路由和故障转移。仅管理员会话可以调用以下接口；请求体与响应均保持 DashScope 官方格式：

```text
POST /api/admin/providers/:providerId/dashscope/hotwords
POST /api/admin/providers/:providerId/dashscope/voices
```

- 热词端点转发到 ASR customization API，可使用官方的 create/list/query/update/delete vocabulary action。
- Qwen/CosyVoice 音色操作转发到 TTS customization API。
- MiniMax 音色请求的 `model` 以 `minimax/` 开头时，转发到 multimodal-generation API。

这些接口使用所选 Provider 保存的 DashScope Key，不接受客户端直接传入供应商密钥。

## 本地配置

同步 ASR、TTS、资源管理和异步文件 ASR 都无需额外存储。异步文件 ASR 请求必须携带 DashScope 可访问的公开 `file_url`。

数据库还需要应用 `0022_request_log_audio_characters.sql`，用于记录 TTS 的真实字符数。

## 计费与日志

| 能力       | 上游真实用量       | billing kind                 |
| ---------- | ------------------ | ---------------------------- |
| ASR 按时长 | 音频秒数           | `audio_per_second`           |
| ASR token  | input/output token | `audio_tokens`               |
| TTS        | `usage.characters` | `audio_characters`           |
| 音色创建   | `usage.count`      | 单独的 Provider 资源操作记录 |

请求日志增加 TTS 字符数，保留上游 request ID、协议、operation、adapter 和最终路由目标。日志不保存音频二进制；文本请求遵循现有 request-body 日志策略。

## 分阶段验收

1. **协议底座**：Provider endpoint、operation、adapter 和按字符计费均有单元测试；现有 OpenAI/Anthropic/Gemini 测试不回归。
2. **HTTP ASR**：用 mock fetch 验证请求映射、同步响应、异步 submit/query、失败状态和真实 usage。
3. **HTTP TTS**：验证 SpeechSynthesizer 与多模态两种请求体、非流式音频、SSE 分片顺序、字符计费。
4. **WebSocket**：分别验证 `/inference` 与 `/realtime` 的握手鉴权、事件转换、二进制转发、正常关闭和上游错误。
5. **Provider 资源**：验证热词与音色的 create/list/query/delete，不把资源操作加入模型故障转移。
6. **Admin/Simulator**：可以配置 DashScope 端点和 adapter；文件 ASR、TTS、实时连接分别可测试。
7. **全量回归**：运行 Core、Proxy、Admin 全部单元测试和构建，再交由人工使用真实 DashScope Key 验收。

## 人工验收清单

1. **flash 转换**：路由快捷预设选 Qwen-Audio-3.0 flash（OpenAI 转换）。调试台（Playground）与模拟器（Simulator）上传短 wav/webm，确认转写文本和 `usage.duration`，Request Logs 记 `audio_per_second`。
2. **flash 透传**：同一模型另建 DashScope HTTP 请求入口（Request Surface）。调试台与模拟器打官方 `input_audio` JSON，确认原生 `output.text` 与 `usage.duration`。
3. **filetrans**：OpenAI transcriptions + 公网 `file_url`（不要传本地 blob）。调试台 submit/poll 后应看到转写文本与时长。
4. 选择 TTS 模型、填写 `input`、`voice` 和 `response_format`，确认页面可以试听和下载，Request Logs 记录字符数。
5. 分别用 `/inference` 与 `/realtime` operation 建立原生 WebSocket，确认启动事件中的公开模型名被替换为 Provider model，二进制可双向传输，终态事件后日志成功落库。
6. 用管理员资源接口各执行一次 list/query；只有确实需要创建资源时再验证 create/delete，避免产生无用的供应商资源。
7. 千问 Token Plan 预设显式配置 `audio.transcriptions.multimodal`（`qwen-audio-3.0-asr-flash` 同步 HTTP），不含 filetrans 异步端点，也不写 `dashscope.base`（避免派生热词 / 异步转写地址）。按量百炼 CN/Intl 使用 `dashscope.base` 即可派生 multimodal 与异步端点。
