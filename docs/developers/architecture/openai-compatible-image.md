# OpenAI 兼容生图透传

本文说明以 OpenAI Images 协议透传的生图上游：OpenAI GPT Image、智谱 GLM Image 与 xAI Grok Imagine。Google Gemini 官方图片模型见 [Gemini 原生生图](./gemini-image.md)。目录导入与通用计费见 [文生图模型](../reference/image-models.md)。

## 共同规则

OpenAI 兼容生图支持两种路由形态：
- **OpenAI 原生透传（`passthrough`）**：适用于 OpenAI GPT Image 与智谱 GLM Image。
- **OpenAI 方言转换适配器**：适用于参数或编辑载荷与标准 OpenAI 存在差异但仍使用 `openai` 协议 `/v1/images/*` 端点的模型（如 xAI `xai-image` / `xai-image-edit`）。旧路由若仍配成 `passthrough` 亦可兼容运行，新建路由默认自动匹配对应方言适配器。MiniMax 图像模型统一归入 `minimax` 原生协议并通过 `minimax-image-generation` / `minimax-image-edit`（以及旧版 `minimax-image`）适配，详见 [MiniMax 生图](./minimax-image.md)。

驱动在 `packages/proxy/src/services/egress/openai-images-driver.ts`（编辑入口经 `dispatchImageEdits` 分发）：

| 客户端路径 | 上游路径 | 格式 |
| ---------- | -------- | ---- |
| `POST /v1/images/generations` | `{openai.base}/images/generations` | JSON |
| `POST /v1/images/edits` | `{openai.base}/images/edits` | multipart（`image` / `image[]`，最多 16 张、总大小 100MB）或 JSON（远程参考图 URL，`images` / `image`，最多 16 张） |

网关构建上游请求体时：

- `prompt` 必填，最长 32,000 字符。OpenAI 透传下 `n` 支持 1–10。
- generations：原样转发 `size`、`quality`、`background`、`output_format`、`output_compression`、`moderation`、`user`、`style`；`response_format` 只在客户端显式传入时转发，因为 GPT Image 不接受这个字段。
- edits：multipart 模式原样转发 `image` / `image[]`（最多 16 张，单文件 20MB、总上传 100MB）、`mask`（如提供）以及 `size`、`quality`、`background`、`output_format`、`output_compression`、`moderation`、`response_format`、`user`；`application/json` 模式原样转发 `images` / `image`（至少 1 张，最多 16 张）与同套标准参数。
- 其它顶层字段（或请求体 / 表单里的嵌套 `extra_body` JSON 对象）作为额外字段深度合并后发往上游（OpenAI SDK 的 `extra_body` 发到线上就是平铺字段；若同时传入，顶层同名字段优先），总量超过 32KB 返回 400。路由 `custom_params` 可注入默认值，用户显式传入的值优先，见 [Route 默认参数合并](../api/user.md#route-默认参数合并)。
- 网关不按模型校验 `size`、`quality` 的取值，越界由上游报错。

按张计费与预检估算时，客户端没传 `size` 时，网关依次读取扩展字段 `resolution`（如 Grok）与 `area`（如 MiniMax H3 Image）作为尺寸档；都没有时按 `auto` 查价。

## OpenAI GPT Image

型号：`gpt-image-2`、`gpt-image-2.5-flare`、`gpt-image-2.5-sunburst`、`gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`（`openai-image.json`）。2.6 发布于 2026-11-04。Flare 面向快速迭代，Sunburst 面向精细编辑和细节画面。模型页只支持 `POST /v1/images/generations` 与 `POST /v1/images/edits`，不支持把这两个 ID 当作 Chat Completions 或 Responses 的主模型。

**端点**：导入模板 **OpenAI** 的 `openai.base` 为 `https://api.openai.com/v1`，派生 generations 与 edits。

**参数规则**：

| 字段 | 官方规则 |
| ---- | -------- |
| `size` | `auto`（默认）或 `宽x高`。两边都是 16 的倍数，长短边比不超过 3:1，最长边不超过 3840，总像素 655,360–8,294,400。超过 `2560x1440` 官方标为实验。常用 `1024x1024`、`1536x1024`、`1024x1536`、`2048x2048`、`2048x1152`、`3840x2160` |
| `quality` | `gpt-image-2`：`low` / `medium` / `high` / `auto`。2.5 与 2.6 的 Sunburst、Flare 另有 `xhigh`、`max`，默认 `auto` |
| `complexity` | 仅 2.6：`low` / `medium` / `high`，省略时为 `high`。不另收费。生成请求里的该字段作为额外字段转发，不要写成路由默认值 |
| `background` | `transparent` / `opaque` / `auto`；透明背景需 `output_format` 为 `png` 或 `webp` |
| `output_format` | `png` / `jpeg` / `webp`。2.6 的 generations 还可为 `svg`、`gif`；edits 不支持这两种。网关原样转发字符串，不校验取值 |
| `frame_count` / `frame_duration_ms` | 仅 `output_format` 为 `gif` 的 generations。`frame_count` 为 2–64，默认 9；`frame_duration_ms` 为 20–2000，按 10 毫秒取整，默认 200。作为额外字段转发 |
| `markup` | 2.5 与 2.6 的 edits 官方支持标记引导。网关的 edits 只转发文本表单字段，文件会被跳过，因此 multipart 里的 markup 文件到不了上游 |
| 参考图 | 走 `/v1/images/edits` multipart |

**计费**：`token` 模式，按响应 `usage` 分项计价。预检按 `quality` × `size` 估算输出 token，见 `packages/core/src/db/image-token-usage.ts`。上表五个型号刊例相同：文本输入 $5、缓存 $1.25，文本输出没有单独刊例（目录记 0）；图像输入 $8、缓存 $2、输出 $30。OpenAI 未公布人民币刊例，目录只保留美元价；导入到人民币计费时按 `USD_TO_CNY_RATE` 换算，不把换算结果写回目录。2.5 与 2.6 的 token 消耗量不能套用 GPT Image 2 的计算器估算。SVG 还要为参考图和写出 SVG 的 token 付费，仍按上述单价，没有单独加价。`complexity` 与 markup 不另收费。指南写明 GPT Image 2 与 2.5 的缓存只出现在 Responses 的 image generation 工具，Images API 直连不计缓存；2.6 模型页把 Responses 标为不支持，目录仍记下官方缓存刊例，实际是否命中以响应 `usage` 为准。

## 智谱 GLM Image

型号：`glm-image`（`zhipu-image.json`）。

**端点**：国内模板 **Zhipu GLM** 的 `openai.endpoints.images.generations` 为 `https://open.bigmodel.cn/api/paas/v4/images/generations`；国际模板 **Z.AI GLM (International)** 为 `https://api.z.ai/api/paas/v4/images/generations`。Coding Plan 模板只有对话，不要用来跑生图。

**参数规则**：

| 字段 | 官方规则 |
| ---- | -------- |
| `size` | `宽x高`，默认 `1280x1280`。推荐 `1568x1056`、`1056x1568`、`1472x1088`、`1088x1472`、`1728x960`、`960x1728`。自定义时两边在 1024–2048 之间、为 32 的倍数，总像素不超过 2^22 |
| `quality` | 只支持 `hd`（默认） |
| 参考图 | 不支持；只有 generations |

**计费**：`per_image` 一口价。

## xAI Grok Imagine

型号：`grok-imagine-image-2.0`、`grok-imagine-image-quality`（`xai-image.json`）。

**端点**：导入模板 **xAI (Grok)** 已同时包含 `openai.endpoints.images.generations`（`https://api.grok.com/v1/images/generations`）与 `openai.endpoints.images.edits`（`https://api.grok.com/v1/images/edits`）。

**适配器**：`xai-image`（generations）与 `xai-image-edit`（edits）。新建路由输入 `grok-imagine-image*` 时默认自动选用对应方言适配器：
- `size` 自动转换：填 `WxH` 时换算为最接近的 `aspect_ratio` 与 `resolution`（长边 ≥ 1800 为 `2k`，否则 `1k`），填 `1k` / `2k` 时仅设 `resolution`，`auto` 省略；原始 `size` 不发给上游。
- 裁剪上游不支持的 `background`、`mask`、`output_format`、`output_compression`、`moderation`、`style`。
- `/v1/images/edits` 使用 `xai-image-edit` 时，客户端既可传标准 `multipart/form-data` 文件，也可直接传 `application/json`：gateway 自动将上传图片转为 `image: { url: "data:...", type: "image_url" }`（多图转为 `images`）后以 JSON 发给 xAI。

**参数规则**：除了兼容上述标准 OpenAI `size` 换算外，比例和分辨率也可作为扩展字段直接写在请求体顶层或 `extra_body` 中并覆盖换算值：

| 字段 | 官方规则 |
| ---- | -------- |
| `aspect_ratio` | `1:1`、`16:9`、`9:16`、`4:3`、`3:4`、`3:2`、`2:3`、`2:1`、`1:2`、`19.5:9`、`9:19.5`、`20:9`、`9:20`、`21:9`、`5:2`、`auto`（默认，由模型决定） |
| `resolution` | `1k`（默认）、`2k` |
| `quality` | 仅 2.0 支持：`low`、`medium`、`auto`（默认）。`auto` 在生成时按 `low` 出图 |
| `n` | 官方 1–10，OpenAI 透传已支持 1–10 |
| 参考图 | xAI 的 `/images/edits` 接受 JSON（`image.url`），网关的 `/v1/images/edits` 现已兼容 `application/json` 透传 |

```python
client.images.generate(
    model="grok-imagine-image-2.0",
    prompt="An astronaut performing EVA in LEO.",
    quality="medium",
    extra_body={"resolution": "2k", "aspect_ratio": "16:9"},
)
```

**计费**：`per_image`。2.0 按分辨率 × quality 分档，网关用 `quality` 与 `resolution` 查 `by_quality_size`；`quality` 缺省或为 `auto` 时按 low 档，`resolution` 缺省时按 1K。价目页的 1.5K 档无法通过 `resolution` 选到，只在上游按该档出图时才适用，网关不会自动识别。xAI 未公布人民币刊例，目录只保留美元价；导入到人民币计费时按 `USD_TO_CNY_RATE` 换算。

**退役**：`grok-imagine-image-quality`（及别名 `grok-imagine-image-pro`）于 2026-11-02 退役，此后请求由 2.0 以 `low` 档出图，按 2.0 的 low 价收费。目录价不支持按日期切换，届时需要把该模型的单价改成 2.0 的 low 档，或让客户端直接改用 `grok-imagine-image-2.0`。

## Google Gemini Nano Banana

官方图片模型见 [Gemini 原生生图](./gemini-image.md)。

## 官方来源

智谱与 xAI 核对于 2026-10-07。OpenAI 生图核对于 2026-11-05：

- [OpenAI · Image generation](https://developers.openai.com/api/docs/guides/image-generation)、[Changelog（2026-11-04）](https://developers.openai.com/api/docs/changelog)、[gpt-image-2.6-flare](https://developers.openai.com/api/docs/models/gpt-image-2.6-flare)、[gpt-image-2.6-sunburst](https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst)
- [智谱 · 图像生成 API](https://docs.bigmodel.cn/api-reference/%E6%A8%A1%E5%9E%8B-api/%E5%9B%BE%E5%83%8F%E7%94%9F%E6%88%90)
- [xAI · Image Generation](https://docs.x.ai/developers/model-capabilities/images/generation)、[Image Editing](https://docs.x.ai/developers/model-capabilities/images/editing)、[grok-imagine-image-2.0](https://docs.x.ai/developers/models/grok-imagine-image-2.0)、[grok-imagine-image-quality 退役说明](https://docs.x.ai/developers/migration/imagine-image-quality-nov-2)
- Gemini 官方图片模型见 [Gemini 原生生图](./gemini-image.md)
