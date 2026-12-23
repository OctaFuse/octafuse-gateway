# 文生图模型（Image Models）

本文说明生图入口、路由、计费与验收。各厂商的端点、参数规则和官方来源见下表。

| 厂商文档 | 覆盖型号 |
| -------- | -------- |
| [OpenAI 兼容生图透传](../architecture/openai-compatible-image.md) | OpenAI GPT Image、智谱 GLM Image、xAI Grok Imagine |
| [Gemini 原生生图](../architecture/gemini-image.md) | Gemini Nano Banana / Flash Image / Pro Image |
| [火山方舟 Seedream 生图](../architecture/volcengine-image.md) | Seedream 5.0 lite / pro / flash / 5.5 |
| [DashScope 原生生图](../architecture/dashscope-image.md) | 千问图像、万相 |
| [MiniMax 生图](../architecture/minimax-image.md) | `image-01`、`image-01-live`；H3 Image 为 `MiniMax-H3-Image`、`MiniMax-H3-Image-Highspeed` |

字段细节见 [用户接口 · Images](../api/user.md#images图片生成--编辑)。

## 入口与路由

文生图不走 `/v1/chat/completions`。OpenAI Images 是默认入口，各厂商另有原生透传入口：

| 客户端路径 | 请求协议 / 能力 | 上游协议 / 能力 | 适配器 | 厂商文档 |
| ---------- | --------------- | --------------- | ------ | -------- |
| `POST /v1/images/generations` | `openai` / `images.generations` | `openai` / `images.generations` | `passthrough` | [OpenAI 兼容](../architecture/openai-compatible-image.md) |
| 同上 | 同上 | `volcengine` / `images.generations` | `volcengine-image` | [火山方舟](../architecture/volcengine-image.md) |
| 同上 | 同上 | `dashscope` / `images.generations.multimodal` | `dashscope-image-qwen`、`dashscope-image-wan` | [DashScope](../architecture/dashscope-image.md) |
| 同上 | 同上 | `minimax` / `images.generations` | `minimax-image-generation` | [MiniMax](../architecture/minimax-image.md) |
| 同上 | 同上 | `minimax` / `images.generations.legacy` | `minimax-image` | [MiniMax](../architecture/minimax-image.md) |
| 同上 | 同上 | `gemini` / `models.generate` | `gemini-image` | [Gemini](../architecture/gemini-image.md#openai-入口gemini-image) |
| `POST /v1/images/edits` | `openai` / `images.edits` | `openai` / `images.edits` | `passthrough` | [OpenAI 兼容](../architecture/openai-compatible-image.md) |
| 同上 | 同上 | `minimax` / `images.edits` | `minimax-image-edit` | [MiniMax](../architecture/minimax-image.md) |
| `POST /volcengine/api/v3/images/generations` | `volcengine` / `images.generations` | 同左 | `passthrough` | [火山方舟](../architecture/volcengine-image.md) |
| `POST /dashscope/api/v1/services/aigc/multimodal-generation/generation` | `dashscope` / `images.generations.multimodal` | 同左 | `passthrough` | [DashScope](../architecture/dashscope-image.md) |
| `POST /minimax/v1/images/generations` | `minimax` / `images.generations` | 同左 | `passthrough` | [MiniMax](../architecture/minimax-image.md) |
| `POST /minimax/v1/images/edits` | `minimax` / `images.edits` | 同左 | `passthrough` | [MiniMax](../architecture/minimax-image.md) |
| `POST /minimax/v1/image_generation` | `minimax` / `images.generations.legacy` | 同左 | `passthrough` | [MiniMax](../architecture/minimax-image.md) |
| `POST /v1beta/models/{model}:generateContent`（及 `streamGenerateContent`） | `gemini` / `models.generate` | 同左 | `passthrough` | [Gemini](../architecture/gemini-image.md) |

失败转移复用 `failoverDispatch`。混合协议的路由池会把同一份请求交给每条路由的适配器各自转换。

MiniMax H3 Image 使用新版图像端点，`image-01` 系列使用旧版端点。参数映射和计费见 [MiniMax 生图](../architecture/minimax-image.md)。

模型的种类按输出模态判定：`output_modalities` 含 `image` 即为生图模型，不能看输入模态（多模态 LLM 也接受图片）。默认的 `/v1/models` 不含纯生图模型，需要 `kind=image` 或 `kind=all`。

### OpenAI 入口的参数速查

下表只列网关自己的处理。各型号的官方取值范围以厂商文档为准。

| 路由 | 尺寸字段 | `n` | 参考图 |
| ---- | -------- | --- | ------ |
| OpenAI 兼容透传 | 顶层字段原样转发，不校验、不改名 | 只能为 1 | GPT Image 走 `/v1/images/edits`；其它厂商经网关只能文生图 |
| `volcengine-image` | `size` 原样转发，包括 `auto` | 1 为单图，2–15 映射成组图；5.0 pro / flash 与 5.5 只能为 1 | generations 的 JSON `image` |
| `dashscope-image-qwen` | 顶层 `size` 原样写入 `parameters.size`。千问用 `宽*高` 或 `auto` | 1–6 | generations 的 JSON `image` |
| `dashscope-image-wan` | 同上。万相用 `1K` / `2K` / `4K` 或 `宽*高` | 1–4 | generations 的 JSON `image` |
| `minimax-image` | 不转发 `size`。`aspect_ratio`、`width`、`height` 有值才原样转发，不填默认比例 | 1–9 | 走原生透传的 `subject_reference` |
| `gemini-image` | `宽x高` 换算成最接近的 `imageConfig.aspectRatio`，长边决定 `1K` / `2K` / `4K` / `8K`；也可只传 `512` / `1K` / `2K` / `4K` / `8K` 或 `auto` | 只能为 1 | generations 的 JSON `image`（data URL） |

## 模型目录

在[官网模型目录](https://octafuse.dev/zh/catalog/models/)查看生图型号和单价。管理后台默认从[目录 API](https://octafuse.dev/api/catalog/models) 读取预设。官网调价不会自动修改已导入的模型，实际计费以实例保存的 `pricing_profile` 为准。

目录 ID 一般与上游的供应商模型名一致。例外是 MiniMax：`minimax-image-01` / `minimax-image-01-live` 的上游模型名填 `image-01` / `image-01-live`；`minimax-h3-image` / `minimax-h3-image-highspeed` 填 `MiniMax-H3-Image` / `MiniMax-H3-Image-Highspeed`。火山方舟用推理接入点时，路由填 `ep-…`。预设不写 `suggested_provider_model_name` 或 `suggested_custom_params`，默认参数由客户端或路由 `custom_params` 注入。退役型号不进预设，库里的旧行需要手工清理。

## 计费

`models.pricing_profile.image_billing_mode` 决定计费方式，两种模式不能混用。金额最后再乘路由的 `charged_factor` / `metered_factor`。请求日志另有结构化列 `billing_kind`、`input_image_count`、`output_image_count`。

| 模式 | 扣费依据 | `pricing_audit.kind` |
| ---- | -------- | -------------------- |
| `token` | 上游 `usage` 分项 × tier 的 `image_*` 与文本单价 | `image_tokens` |
| `per_image` | 确认输出张数 × 出图单价，加参考图张数 × `image.input` 单价；不需要 `tiers` | `image_per_image` |

### token 模式

```text
charged ≈
  text_input × input_price
+ cached_text × cache_read_price
+ image_input × image_input_price
+ cached_image_input × image_input_cache_price
+ image_output × image_output_price
（单价均为每百万 token；再 × charged_factor）
```

### per_image 模式

```text
charged ≈
  output_unit × confirmed_output_count
+ input_unit × reference_count
（再 × charged_factor）
```

单价按 `by_quality_size`（键为 `quality:size`）→ `by_quality` → `by_size` → `default` 的顺序查找，键不区分大小写。查价用的 `quality` 与 `size` 来源：

- `quality` 取请求值，缺省为 `auto`。
- `size` 取请求的 `size`；没有时取扩展字段 `resolution`（xAI 用它选 1k / 2k）；都没有时为 `auto`。
- 火山方舟两条入口把 `宽x高` 按像素换算成档位；千问 3.0 Pro 从响应 `usage.output_image_type` 反推 `1k` / `2k`。换算结果会覆盖请求里的 `size`。

### 零费用规则

| 情况 | 行为 |
| ---- | ---- |
| 成功出图 | token 按响应 `usage` 分项；per_image 按有效图片数与参考图数，忽略 usage |
| 客户端取消、网关超时（合成 504，请求已发出）、结果不明 | 零费用，与 `uncertain_result_policy` 无关 |
| 明确的上游错误、网络 502、空结果 | 零费用 |
| 没有 `image_billing_mode`，且 tier 里没有正的 `image_*` | 不计费 |
| 只有旧的 `image` 块、没有显式 `per_image` | 不计费，避免旧数据突然扣款 |

### 预检

| 模式 | 预检 | 最终扣费 |
| ---- | ---- | -------- |
| `token` | 按 `quality` × `size` 估算输出 token（偏保守）× 单价 × 最高 `charged_factor`。路由池全是 `gemini-image` 时改按 Gemini 的 `imageSize` 估算，见 [Gemini](../architecture/gemini-image.md#计费) | 成功响应的 `usage` |
| `per_image` | 出图单价 × 请求张数 + 参考图单价 × 参考图数，再 × 最高 factor | 成功响应的有效图片数 |

预检只拦额度，不落成实扣。管理后台的路由与模型页只展示目录价：token 模式显示 `/1M` 分项，per_image 显示 `/image` 单价。

## 路由配置清单

1. 模型 ID 选目录里的生图模型。
2. 按上方“入口与路由”表选请求协议、上游协议与适配器。
3. 供应商模型名一般与目录 ID 相同。MiniMax 的 image-01 系列去掉 `minimax-` 前缀；H3 Image 填 `MiniMax-H3-Image` 或 `MiniMax-H3-Image-Highspeed`。火山方舟可填 `ep-…`。
4. 供应商配好 Key 与对应协议的端点，见各厂商文档。
5. 可选 `custom_params`，如默认 `watermark: false`；用户显式传入的值优先。
6. 按业务设置 `charged_factor` / `metered_factor`。

## 运营验收

管理后台没有独立的生图页，闭环是路由（Routes）→ 调试台（Playground）→ 模拟器（Simulator）→ 请求日志（Request Logs）。

1. 导入供应商与生图模型预设。
2. 建路由。路由页的计费栏应显示 `/1M`（token）或 `/image`（per_image）。
3. 在调试台出图。调试台直连上游，不计费、不写请求日志。
4. 用模拟器或 curl 打代理服务，在请求日志核对：
   - token 模型：`pricing_audit.kind=image_tokens`，`charged_cost` 随 usage 分项变化。
   - per_image 模型：`pricing_audit.kind=image_per_image`，`output_image_count` 与实际张数一致，`output_unit_price` 与目录档位一致。
5. 各厂商的特有检查见厂商文档的“验收”一节。

逐步细节见 [Admin API · gpt-image-2 验收](../api/admin.md#运维验收文生图模型-gpt-image-2) 与 [Seedream 验收](../api/admin.md#运维验收国内文生图-seedream-火山方舟)。

## 新增或更新模型

1. 在官网仓库的 `catalog/models/` 维护型号和定价。`modalities.output` 要包含 `image`，每个定价分支都要填写 `image_billing_mode`。运行 `npm run build && npm run check:site`。
2. 新接入厂商时，补充厂商文档、本文开头的链接和 `scripts/catalog/check-website-catalog.ts` 中的 `imageVendorDocs`。只改价格无需改文档。
3. 在 Gateway 运行 `npm run check:website-catalog`，仓库位置见[本地开发](../local-development.md#8-目录模板与单测)。

已部署实例可在管理后台核对并更新价格。如需迁移旧计费模式，先运行 `node scripts/db/migrate-image-billing-modes.mjs --dry-run` 核对脚本覆盖的型号和变更。

## 相关代码与文档

| 主题 | 路径 |
| ---- | ---- |
| Images 用户接口 | [api/user.md · Images](../api/user.md#images图片生成--编辑) |
| 运维验收 | [api/admin.md](../api/admin.md) |
| 供应商导入预设 | [provider-import-presets.md](./provider-import-presets.md) |
| 流式计费与取消（Chat；生图的取消语义并列） | [streaming-billing.md](./streaming-billing.md) |
| OpenAI 入口与扩展字段 | `packages/proxy/src/routes/v1/images.ts`、`packages/proxy/src/services/image-generation-extras.ts` |
| Gemini OpenAI 入口转换 | `packages/core/src/gemini-image-openai.ts`、`packages/proxy/src/services/egress/gemini-openai-image-driver.ts` |
| 按张查价与计费 | `packages/core/src/db/pricing-profile.ts`、`packages/proxy/src/services/image-usage-charge.ts` |
| token 预检估算 | `packages/core/src/db/image-token-usage.ts` |
