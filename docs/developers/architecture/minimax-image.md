# MiniMax 生图

本文说明 MiniMax 原生协议（`minimax`）下的三个图像端点（新版文生图 `/images/generations`、新版图像编辑 `/images/edits` 与兼容旧版 `image-01*` 的 `/image_generation`），以及 OpenAI Images 入口如何通过适配器转到这三个端点。协议族与鉴权与 [MiniMax 音频](./minimax-audio.md) 相同；官方供应商预设中 `minimax.base` 在中国区为 `https://api.minimax.cn/v1`，国际区为 `https://api.minimax.io/v1`（不再在 `openai.endpoints` 中内置图像端点）。

## 路由能力

| 形态 | request protocol | request operation | 客户端入口 | 上游能力 (`minimax`) | 适配器 | 说明 |
| ---- | ---------------- | ----------------- | ---------- | -------------------- | ------ | ---- |
| 新版文生图透传 | `minimax` | `images.generations` | `POST /minimax/v1/images/generations` | `{minimax.base}/images/generations` | `passthrough` | JSON 原样转发（仅替换 `model`），支持非流式与 `stream: true` SSE，按 token 计费 |
| 新版文生图转换 | `openai` | `images.generations` | `POST /v1/images/generations` | `{minimax.base}/images/generations` | `minimax-image-generation` | OpenAI 参数转为 MiniMax 原生格式，`size` (`1K`/`2K`/`4K`) 转 `area`，透传 `output_compression`（0–100），响应保持 OpenAI `data[]` |
| 新版图像编辑透传 | `minimax` | `images.edits` | `POST /minimax/v1/images/edits` | `{minimax.base}/images/edits` | `passthrough` | 同时支持 `application/json`（`images[]`）与 `multipart/form-data`，支持非流式与 SSE，按 token 计费 |
| 新版图像编辑转换 | `openai` | `images.edits` | `POST /v1/images/edits` | `{minimax.base}/images/edits` | `minimax-image-edit` | OpenAI JSON/multipart 参考图统一洗为 `images: [{ image_url }]`，`size` (`1K`/`2K`/`4K`) 转 `area`，支持 `output_compression`（0–100） |
| 旧版 `image-01*` 透传 | `minimax` | `images.generations.legacy` | `POST /minimax/v1/image_generation` | `{minimax.base}/image_generation` | `passthrough` | 兼容历史模型 `image-01` / `image-01-live`（含 `subject_reference` 图生图），国内端会自动兼容 `api.minimaxi.com`，按成功张数计费 |
| 旧版 `image-01*` 转换 | `openai` | `images.generations` | `POST /v1/images/generations` | `{minimax.base}/image_generation` | `minimax-image` | OpenAI 请求转 MiniMax 旧版 `/image_generation`；不转发 `size`，响应改写成 OpenAI `data[]`，按成功张数计费 |

---

## 新版图像端点（`MiniMax-H3-Image*` 及后续模型）

适用于 `minimax-h3-image`、`minimax-h3-image-highspeed`（2026-11-10）等新版图像模型，上游模型名称分别填 `MiniMax-H3-Image` 与 `MiniMax-H3-Image-Highspeed`。

### 端点与模式
- **原生入口（推荐用于全量原生参数与 SSE 流式）**：`POST /minimax/v1/images/generations` 与 `POST /minimax/v1/images/edits`（亦兼容 `/v1/minimax/...` 前缀），直接转发至 `{minimax.base}/images/generations` 与 `{minimax.base}/images/edits`，支持 JSON（含 `stream: true` SSE）与 edits 的 `multipart/form-data`，超时 600 秒。
- **OpenAI 兼容入口**：`POST /v1/images/generations`（`minimax-image-generation`）与 `POST /v1/images/edits`（`minimax-image-edit`，同时支持 `multipart/form-data` 上传与 `application/json` 参考图）。

### 参数映射与校验（`minimax-image-generation` / `minimax-image-edit`）
- `prompt` 上限 32,000 字符；关闭提示词增强时大约前 4K token 生效。文生图默认开启提示词增强，可通过 `disable_prompt_enhanced: true` 关闭；图像编辑始终增强。
- `n` 支持 1–10，edits 参考图最多 16 张（multipart 上传总大小上限 100MB）。
- `size` 传 `1K` / `2K` / `4K` 时自动映射为 `area`；若客户端同时通过 `extra_body` 或顶层传入 `area` / `aspect_ratio`，网关自动移除 `size` 以避免与 `WIDTHxHEIGHT` 冲突触发上游 400。
- 透传 `output_format`、`output_compression`（0–100 整数）、`response_format`、`user`；自动裁剪上游不支持的 `quality`、`background`、`style`、`moderation`、`mask`（以及 generations 上的 `image`）。
- `area`、`aspect_ratio`、`disable_prompt_enhanced` 等特有参数可通过 OpenAI SDK `extra_body`、请求体顶层字段或 edits `extra_body` 表单字段传入。
- `aspect_ratio` 支持 `1:3–3:1`，输出面积最高 20M 像素；不支持预览图、蒙版编辑与透明背景。

### 计费
计费模式为 `token`。国际区刊例（每 1M token）：标准版文本输入 $2.3、图像输入 $1.5、图像输出 $3.8；高速版文本输入 $2.3、图像输入 $3、图像输出 $7.6。中国区官方人民币刊例：标准版 ¥15 / ¥10 / ¥25，高速版 ¥15 / ¥20 / ¥50。目录只记标准刊例价，限时折扣不写入目录。

---

## 旧版 `image-01` / `image-01-live` 兼容（`images.generations.legacy`）

历史模型 `image-01`、`image-01-live`（目录预设 `minimax-image-01`、`minimax-image-01-live`）使用独立能力 `images.generations.legacy`（上游路径 `{minimax.base}/image_generation`）。

- **域名自动兼容**：当中国区配置主流的 `minimax.base = https://api.minimax.cn/v1` 时，网关仍可直接按当前配置或由 `resolveMiniMaxLegacyImageEndpoint` 解析到 `image_generation`；若配置了独立 `endpoints.minimax.endpoints["images.generations.legacy"]` 则优先使用显式 URL。
- **转换与透传规则**：OpenAI 转换适配器 `minimax-image` 不转发 `size`、`quality`、`background`；`aspect_ratio`、`width`、`height` 有值才原样转发，`n` 为 1–9，`response_format=b64_json` 映射为 `base64`，`url` 与 `base64` 均改写为 OpenAI `data[]`。额外字段（如 `prompt_optimizer`、`aigc_watermark`、`seed`、`style`、`subject_reference`）写在顶层或 `extra_body` 深度合并，超时 120 秒。
- **状态码与计费**：上游 HTTP 2xx 但 `base_resp.status_code` 非 0 时按 [MiniMax 音频](./minimax-audio.md#同步语音合成透传) 同表改写 HTTP 状态。成功张数优先读 `metadata.success_count`，否则统计 `data.image_urls` / `data.image_base64` 非空项，`image_billing_mode` 为 `per_image`。

## 调试台与模拟器

调试台直连上游，不计费、不写请求日志：
- 转换路由（`minimax-image-generation`、`minimax-image-edit`、`minimax-image`）使用 OpenAI 编辑器（支持参考图上传），按对应适配规则转为 MiniMax 原生请求后发往上游并预览返回图像。
- 原生透传路由（`images.generations`、`images.edits`、`images.generations.legacy`）直接发送 MiniMax JSON 或 multipart 载荷（调试台替换 `model` 并支持编辑参考图预览）。
模拟器支持直接向 `POST /minimax/v1/images/generations`、`POST /minimax/v1/images/edits` 与 `POST /minimax/v1/image_generation` 发包测试。

## 官方来源

核对于 2026-10-07（image-01）与 2026-12（新版生图/编辑端点）：

- [MiniMax · 图片生成 (H3 Generations)](https://platform.minimax.cn/docs/api-reference/image-generation-h3-generations)
- [MiniMax · 图像编辑 (H3 Edits)](https://platform.minimax.cn/docs/api-reference/image-generation-h3-edits)
- [MiniMax · 文生图 (Legacy image-01)](https://platform.minimaxi.com/docs/api-reference/image-generation-t2i.md)
- [MiniMax · 图生图 (Legacy image-01)](https://platform.minimaxi.com/docs/api-reference/image-generation-i2i.md)
- [MiniMax 国际区定价](https://platform.minimax.io/docs/guides/pricing.md)
- [MiniMax 中国区定价](https://platform.minimaxi.com/docs/guides/pricing.md)
