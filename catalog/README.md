# OctaFuse Catalog

本目录是 OctaFuse Gateway 全部公开静态导入目录的单一事实来源（Single Source of Truth）：

| 路径 | 内容 | 公开 API（官网静态分发） | 详细规范 |
| --- | --- | --- | --- |
| `providers.json` | 供应商导入模板（端点、协议、预设请求头、多语言展示名与链接） | `/api/catalog/providers` | [供应商导入模板维护约定](../docs/developers/reference/provider-import-presets.md#维护约定) |
| `models/*.json` | 模型模板，按厂商与模型类型拆分（LLM / Image / ASR / TTS / Embedding） | `/api/catalog/models`、`/api/catalog/models-by-vendor/{vendor}` | [模型模板样例与字段说明](./examples/README.md) · [模型类型判定](../docs/developers/reference/model-kinds.md) |
| `provider-models/*.json` | 各供应商当前支持的上游模型名称、操作与标准模型 ID 映射 | `/api/catalog/provider-models` | 见下文「供应商模型映射」 |
| `mcp-servers.json` | 远程 Streamable HTTP MCP 服务接入模板 | `/api/catalog/mcp-servers` | 见下文「远程 MCP 服务目录」 |
| `vendors.json` | 厂商 `key` 与显示名字典 | 由官网构建页与校验读取 | 见下文「模型与厂商字典」 |
| `examples/` | 模型模板字段样例与说明（不进入公开 API） | — | [examples/README.md](./examples/README.md) |

## 通用贡献与同步规则

- **贡献分支规则**：依据 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 的贡献规则，所有目录新增与修正请统一向 **`develop`** 分支提交 PR（不要直接改 `main` 或 `octafuse-website/catalog/`）。
- **只信官方文档、严禁凭空编造**：端点、模型规格、刊例价、退役日期和 MCP 接入方式均以各厂商当前官方文档为准；**禁止**写入任何真实 API Key、Token、内网地址或私密信息。
- **无需改 `CHANGELOG.md` / `.changeset/`**：纯 `catalog/**` 目录条目增改独立同步发布，**不要**写入根目录 `CHANGELOG.md` 的 `## Unreleased`，也不要新建 `.changeset/*.md`（仅在导入逻辑、校验规则或协议适配器代码变化时按常规记录）。
- **免发版自动同步**：合入 `develop` 后，`.github/workflows/sync-catalog.yml` 会先执行 `npm run check:catalog` 与单测，再将本目录自动同步至 `OctaFuse/octafuse-website/catalog/`，由官网 Cloudflare Pages 静态发布，线上 Admin 在缓存刷新后读取。`.github/workflows/release.yml` 已忽略 `catalog/**`，仅改本目录不会触发 Gateway 发版或 Docker 镜像构建。
- **向后兼容注意**：`develop` 上的目录改动会直接同步给线上旧版 Admin 读取；若模板依赖尚未发布的新协议或新字段，需确认旧版解析器可安全忽略或兼容。

## 校验命令

修改本目录任意文件后，在仓库根目录运行：

```bash
npm run check:catalog
```

如需同时核对本地并列 `../octafuse-website/catalog/` 是否一致，可追加 `-- --check-website-sync`（仓库不在同级目录时可通过 `OCTAFUSE_WEBSITE_ROOT` 指定路径）。

---

## 1. 模型与厂商字典（`models/*.json`、`vendors.json`）

完整字段说明与 5 类样例见 **[`examples/README.md`](./examples/README.md)**，模型类型判定见 **[`docs/developers/reference/model-kinds.md`](../docs/developers/reference/model-kinds.md)**。高频要点：

- **先查厂商字典**：新增厂商须先在 `vendors.json` 登记 `{ "key": "...", "label": "..." }`，再在 `models/` 按类型拆文件（`<vendor>.json`、`<vendor>-image.json`、`<vendor>-audio-asr.json`、`<vendor>-audio-tts.json`、`<vendor>-embedding.json`）。
- **不要写 `kind`**：`kind` 由模态与计费模式派生；`description` 与 `i18n.en` 一致，并补齐 `zh`、`ja`、`ko`。
- **十进制换算**：`context_window` 与 `max_tokens` 按 **K = 1000、M = 1000000** 写整数（如 `512000`、`1000000`），描述文本中写 `512K`、`1M`；厂商未公布时省略字段，不写 `null`。
- **只写官方刊例价**：`pricing` 至少保留 `usd` 或 `cny` 之一（Token 单价按每百万 token；分档末档 `upto: null`），缺失币种留空由 Admin 按汇率换算。
- **退役日期 `retired`**：仅在厂商官方公告了明确下线日期时填 `YYYY-MM-DD`，未公布时不写；已退役模型不得保留在 `provider-models/*.json`。

## 2. 供应商模板（`providers.json`）

完整规则见 **[`docs/developers/reference/provider-import-presets.md#维护约定`](../docs/developers/reference/provider-import-presets.md#维护约定)**。高频要点：

- **主键与展示名分离**：顶层英文 `name` 会写入 `providers.kind`，并作为额度适配器和 `provider-models/*.json` 的关联键——**已发布的 `name` 改名必须带数据迁移**，不可直接修改。
- **分类与套餐标签**：每条预设必须填写 `category`（枚举：`model_vendor` 模型原厂、`cloud` 云平台、`aggregator` 聚合平台、`other` 其他）；专用于订阅或套餐端点的预设（如 `Coding Plan`、`Token Plan`、`Agent Plan`、`Step Plan` 等）可附带 `"plan": true`，供管理后台列表与导入目录按「仅看套餐」筛选。
- **四语展示名必填且不重名**：`catalog.i18n.{zh,en,ja,ko}.{name,description}` 须全部提供，同一语言内展示名不可重复；技术细节写进 `description`，不塞进名称括号。
- **预设请求头 `custom_params`**：只能为当前模板已声明 `endpoints` 的协议配置 `headers`；头名不可重复、禁止填写受保护头（如 `Host`、`Content-Type`、`Content-Length`、`Connection`、`Transfer-Encoding`），值为可打印 ASCII 字符串，禁止写入真实密钥。
- **链接约定**：`catalog.links.platform` 保持官方主页，可选 `api_keys`、`referral`（均须公网 `https://`；不要用邀请链接覆盖 `platform`）。

## 3. 供应商模型映射（`provider-models/*.json`）

用于为管理后台路由编辑页提供“供应商模型名称”候选及标准模型映射，按厂商拆分在 `provider-models/<vendor>.json`（每个文件是 JSON 数组）：

```json
[
	{
		"provider": "OpenAI",
		"models": [
			{
				"id": "gpt-5.4",
				"label": "GPT-5.4",
				"model_id": "gpt-5.4",
				"operations": ["chat", "responses"]
			}
		]
	}
]
```

- `provider`（必填）：必须与 `providers.json` 中的顶层 `name` 精确一致，全目录不可重复。
- `models[].id`（必填）：发往该上游供应商的实际模型名，同一 `provider` 下不可重复。
- `models[].label`（可选）：路由编辑下拉框的友好展示名。
- `models[].model_id`（可选）：关联 `catalog/models/*.json` 的标准模型 `id`；**仅保留当前在售/未退役模型**（`retired <= 今天` 的模型会被 `npm run check:catalog` 拦截）。
- `models[].operations`（可选）：该上游模型支持的操作标识（如 `chat`、`responses`、`images.generations`、`images.edits`、`audio.speech`、`audio.transcriptions`、`audio.transcriptions.realtime`）；原生协议供应商（如 ElevenLabs、MiniMax）须与核心适配器规则匹配。

## 4. 远程 MCP 服务目录（`mcp-servers.json`）

仅收录**已验证可用、支持远程 Streamable HTTP** 的公开或云托管 MCP 服务（不收录本地 `stdio` 进程和旧版 SSE 服务）。校验逻辑实现在 [`packages/admin/lib/mcp-catalog.ts`](../packages/admin/lib/mcp-catalog.ts) 与 [`scripts/catalog/check-catalog.ts`](../scripts/catalog/check-catalog.ts)。

### 字段契约

| 字段 | 必填 | 约束说明 |
| --- | --- | --- |
| `id` / `slug` | 是 | 1–40 位小写字母、数字或连字符（`^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$`），不可为保留字 `builtin`，各自全局唯一 |
| `category` | 是 | 枚举：`docs`、`search`、`dev`、`design`、`productivity`、`other` |
| `url` | 是 | 公网 `https://` 地址（禁 `localhost` / 内网后缀 / URL 用户信息），或 `null`（需部署方自填地址） |
| `url_is_template` | 否 | 布尔值。仅当 `url` 的路径或查询参数包含 `{{UPPER_SNAKE_CASE}}` 占位符时设为 `true`（主机名禁止占位符）；未设 `true` 时 `url` 禁止出现 `{{` / `}}` |
| `auth.type` | 是 | 枚举：`none`、`headers`、`query`、`oauth` |
| `auth.headers` | 否 | 最多 10 项：`{ "key": "...", "value_prefix"?: "Bearer ", "required"?: true }`。禁止 `Host`、`Content-Length`、`Connection`、`Transfer-Encoding` 及重复头名；`value_prefix` 为可打印 ASCII（≤ 64 字符且不含 `{{...}}`），**严禁写真实密钥** |
| `auth.oauth` | 否 | `{ "recommended_scopes"?: string[] }`，最多 20 个非空白 ASCII scope，总长度 ≤ 2048 |
| `defaults` | 否 | 可选 `timeout_ms`（整数 `1000`–`120000`）、`max_response_bytes`（整数 `1000`–`8000000`） |
| `i18n` | 是 | 必须同时提供 `zh`、`en`、`ja`、`ko` 四种语言；每种均须含 `name`（≤ 120 字符）和 `description`（≤ 2000 字符），建议附带 `setup_hint`（≤ 2000 字符）说明接入要点 |
| `links` | 否 | 仅允许 `homepage`、`docs`、`api_keys` 三个键，值均为公网 `https://` 地址 |

### 最小示例

```json
{
	"id": "example-mcp",
	"slug": "example-mcp",
	"category": "search",
	"url": "https://mcp.example.com/mcp",
	"auth": {
		"type": "headers",
		"headers": [
			{
				"key": "Authorization",
				"value_prefix": "Bearer ",
				"required": true
			}
		]
	},
	"defaults": {
		"timeout_ms": 60000
	},
	"i18n": {
		"zh": {
			"name": "Example MCP",
			"description": "面向智能体的远程搜索 MCP 服务。",
			"setup_hint": "在 Authorization 请求头的 Bearer 后补充控制台 API Key。"
		},
		"en": {
			"name": "Example MCP",
			"description": "Remote search MCP server for AI agents.",
			"setup_hint": "Append your console API key after Bearer in the Authorization header."
		},
		"ja": {
			"name": "Example MCP",
			"description": "AI エージェント向けのリモート検索 MCP サーバーです。",
			"setup_hint": "Authorization ヘッダーの Bearer の後に API キーを入力してください。"
		},
		"ko": {
			"name": "Example MCP",
			"description": "AI 에이전트를 위한 원격 검색 MCP 서버입니다.",
			"setup_hint": "Authorization 헤더의 Bearer 뒤에 API 키를 입력하세요."
		}
	},
	"links": {
		"homepage": "https://example.com",
		"docs": "https://docs.example.com/mcp",
		"api_keys": "https://console.example.com/api-keys"
	}
}
```
