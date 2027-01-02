# MiniMax 音频

`minimax` 是上游协议族，和 OpenAI、Anthropic、Gemini、DashScope 并列，不是供应商名称。国内与国际 MiniMax 原生接口共用一套路径：Bearer 鉴权，Base 分别为 `https://api.minimax.cn/v1` 与 `https://api.minimax.io/v1`。

客户端可以继续调用 OpenAI `POST /v1/audio/transcriptions`，由适配器 `minimax-asr-file` 转到 MiniMax。也可以直接调用原生透传 `POST /minimax/v1/speech_to_text`。同步语音合成走 `POST /minimax/v1/t2a_v2`。生图见 [MiniMax 生图](./minimax-image.md)。

## 当前能力

只配置 Base 时，网关派生下表中的地址。视频和音乐还没有能力项。

| 能力 | 派生路径 | 说明 |
|------|----------|------|
| `audio.transcriptions` | `{base}/speech_to_text` | 文件转写，模型 `asr-1.0` |
| `audio.speech` | `{base}/t2a_v2` | 同步语音合成。非流式 JSON 与 `stream: true` 的 SSE 共用这一项 |

## 适配器

| 适配器 | 转换 |
|--------|------|
| `minimax-asr-file` | OpenAI multipart 转写 → MiniMax `POST /v1/speech_to_text`。`srt` / `vtt` 由网关生成 |
| `passthrough` · `minimax/audio.transcriptions` | 公开 `POST /minimax/v1/speech_to_text`，表单和响应原样转发，只把 `model` 换成供应商模型名 |
| `minimax-tts` | OpenAI `POST /v1/audio/speech` → MiniMax `POST /v1/t2a_v2`。响应改成音频字节或 OpenAI speech SSE |
| `passthrough` · `minimax/audio.speech` | 公开 `POST /minimax/v1/t2a_v2`，JSON 与 SSE 原样转发，只把 `model` 换成供应商模型名 |

文件转写的供应商模型名填 `asr-1.0`。转换路由的对外协议保持 OpenAI `audio.transcriptions`，上游协议选 `minimax`。透传路由的对外协议和上游协议都是 `minimax` / `audio.transcriptions`。

语音合成的供应商模型名填 `speech-2.8-hd` 或 `speech-2.8-turbo`。转换路由用适配器 `minimax-tts`：对外协议是 OpenAI `audio.speech`（`POST /v1/audio/speech`），上游是 `minimax` / `audio.speech`。`voice` 填 MiniMax `voice_id`。支持 `mp3`、`pcm`、`flac`、`wav`，语速 `0.5`–`2`。非流式把 hex 解码成音频字节；`stream_format=sse` 转成 OpenAI `speech.audio.delta` / `speech.audio.done`，并设置 `stream_options.exclude_aggregated_audio`，避免尾帧重复整段音频。`instructions`、`opus`、`aac` 以及范围外的语速会直接 400。计费仍用 `extra_info.usage_characters`。

透传路由的对外协议和上游协议都是 `minimax` / `audio.speech`。

转换入口未单独映射的官方字段，按 MiniMax 结构写在请求体顶层（OpenAI SDK 用 `extra_body`）。`vol`、`pitch`、`sample_rate` 和 mp3 的 `bitrate` 只在缺省时填入，因此路由 `custom_params` 和额外字段都能覆盖。`model`、`stream`、`stream_options`、`output_format` 和 `audio_setting.format` 由网关保留。转写的额外表单字段同样转发；`response_format` 仍由网关按客户端格式映射。

```python
client.audio.speech.create(
    model="speech-2.8-hd",
    input="你好，欢迎使用 OctaFuse Gateway。",
    voice="male-qn-qingse",
    extra_body={"voice_setting": {"emotion": "happy", "pitch": 2}, "language_boost": "Chinese"},
)
```

## 请求与回包

- 表单字段是 `model`、`file`、`response_format`，以及路由请求参数（例如 `timestamp_level`）。
- `language` 放在请求头里（BCP-47，如 `zh`、`en`、`yue`），不进表单。
- `prompt` 和 `temperature` 丢弃，路由编辑器会标成已知不支持。
- 客户端要 `text` 或 `json` 时，上游请求 `json`。
- 客户端要 `verbose_json` 或 `diarized_json` 时，上游请求 `verbose_json`，原样返回（含 `segments[].speaker`）。
- 客户端要 `srt` 或 `vtt` 时，上游仍请求 `verbose_json`，网关用 `segments` 在本地生成字幕。这样计费始终能读到上游的 `duration`。
- 透传不改 `response_format`，也不生成 `srt` / `vtt`。客户端按 MiniMax 原生取值发送（`json` 或 `verbose_json`），网关原样返回。
- 错误沿用 MiniMax 的 OpenAI 风格错误体，状态码原样返回。
- 不支持流式转写。单文件上限沿用网关现有的 25MB，比 MiniMax 的 50MB 更严。

## 计费

按上游返回的 `duration` 按秒计费，没有最低时长。目录价：人民币 2.50 元/小时（`0.000694444` 元/秒），美元 $0.38/小时（`0.000105556` 美元/秒）。模型预设 ID 是 `minimax-asr-1.0`。

## 供应商配置

导入预设「MiniMax」会写入 `minimax.base = https://api.minimax.cn/v1`，OpenAI Chat / Responses 与 Anthropic Messages 也使用 `api.minimax.cn`。已经导入的供应商不会自动改写已保存的端点，需要在供应商同步里确认。

调试台按所选适配器组装 multipart，并把 `language` 放进请求头。转换路由在模拟器里走 `POST /v1/audio/transcriptions`。透传路由走 `POST /minimax/v1/speech_to_text`：表单里的 `language` 由网关转到请求头，响应保持上游原文。

## 同步语音合成透传

公开路径 `POST /minimax/v1/t2a_v2`，上游 `{base}/t2a_v2`。网关只替换 `model`，加上 Bearer，并应用路由额外请求头。非流式和 `stream: true` 共用 operation `audio.speech`，用请求体里的 `stream` 区分，不另拆 `.stream`。不做异步 `t2a_async_v2`。超时 120 秒。

请求体沿用 MiniMax 官方字段：`text`、`voice_setting.voice_id`、`audio_setting`、`stream`、`output_format`（非流式默认 `hex`）。目录模型预设是 `minimax-speech-2.8-hd`（人民币 ¥0.00035/字符，美元 $0.0001/字符）和 `minimax-speech-2.8-turbo`（人民币 ¥0.0002/字符，美元 $0.00006/字符）。一个汉字在上游按 2 个字符计，网关直接使用 `extra_info.usage_characters`，不自行换算。

非流式成功时响应仍是上游 JSON。SSE 原样转发，并扫描最后一帧 `data.status = 2` 里的 `usage_characters`。若某一帧 `base_resp.status_code` 非 0，usage 记 `stream_error`，不计费；流已经开始，HTTP 状态保持 200。

上游 HTTP 已是 2xx，但 JSON 里 `base_resp.status_code` 非 0 时，body 原样返回，HTTP 状态按业务码改写，故障转移、熔断、请求日志和不计费沿用现有非 2xx 逻辑：

| `status_code` | HTTP |
|---------------|------|
| 0 | 200 |
| 1002、1039 | 429 |
| 1004、2049 | 401 |
| 1008 | 402 |
| 1026、1042、2013 | 400 |
| 1001 | 504 |
| 其它非 0 | 502 |

上游本身已是非 2xx 时，不改写状态码。

调试台对非流式成功响应会在服务端把 `data.audio` 的 hex 解码成音频字节再播放，Content-Type 取 `extra_info.audio_format`。`stream: true` 时展示 SSE。模拟器打公开路径，在浏览器里解码 hex 或最后一帧完整音频。
