# 模型模板样例

`catalog/models/` 里的 JSON 会进入公开目录。本目录只说明各类型的字段结构，构建、`check:catalog` 和官网 `check:site` 不读取这里的文件。

真实条目按厂商和类型分文件：

| 类型 | 派生 kind | 文件名 | 样例 |
| --- | --- | --- | --- |
| 对话 / 补全 | `llm` | `<vendor>.json` | [example-llm.json](example-llm.json) |
| 文生图 | `image` | `<vendor>-image.json` | [example-image.json](example-image.json) |
| 语音识别 | `asr` | `<vendor>-audio-asr.json` | [example-audio-asr.json](example-audio-asr.json) |
| 语音合成 | `tts` | `<vendor>-audio-tts.json` | [example-audio-tts.json](example-audio-tts.json) |
| 向量 | `embedding` | `<vendor>-embedding.json` | [example-embedding.json](example-embedding.json) |

不要写 `kind`。判定顺序以 Gateway [模型类型](https://github.com/OctaFuse/octafuse-gateway/blob/develop/docs/developers/reference/model-kinds.md) 为准：输出含 `embedding` 为向量，输出含 `image` 为文生图，再看有效的 `audio_billing_mode`，最后才按模态签名，其余为 `llm`。多模态对话模型的输入可以含 `image`、`audio`、`video`，输出仍是 `text`。

每条记录是 JSON 数组中的一个对象。`description` 与 `i18n.en` 相同，并提供 `zh`、`ja`、`ko`。`vendor` 必须已在 `catalog/vendors.json`。没有公布的数字就省略字段，不要写 `null`。`context_window` 与 `max_tokens` 只在厂商公布时写成整数（K = 1000，M = 1000000）：文生图和语音合成不写这两项；向量只在有输入上限时写 `context_window`，不写 `max_tokens`；语音识别只在按 Token 计费且厂商公布了上下文或最大输出时写。`pricing` 至少保留 `usd` 或 `cny` 之一，金额用该币种的官方刊例；没有官方刊例的币种省略。Token 单价按每百万 token 填写。分档的末档 `upto` 必须写 `null`，表示没有上界。向量和按图片 Token 计费时，文本侧 `output_price` 为 0 时要保留。没有缓存价就不写 `cache_read_price`、`cache_write_price`。`released` 与 `retired` 各类型共用，都是可选的 `YYYY-MM-DD`。知道厂商发布日就写 `released`，不知道就省略。`retired` 只在厂商公布停止提供的日期时填写。上游模型名与目录 `id` 不同时，用 `suggested_provider_model_name`，键是 `catalog/providers.json` 里的供应商 `name`。

同一类型有多种计费时，样例用多条记录各写一种。按秒、按字符、按张的模式不要再带 `tiers`。样例中的 id、厂商和价格都是占位。
