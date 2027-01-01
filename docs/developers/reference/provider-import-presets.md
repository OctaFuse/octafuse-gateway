# 供应商导入模板

管理后台的供应商（Providers）页面点击「添加（Add）」即可打开供应商目录（Provider catalog）批量选择官方预设导入，或点击「手动添加（Add manually）」创建自定义供应商；预设会预填各协议的基础地址或能力端点及预设请求头，导入后打开供应商卡片填写真实的上游 API Key 即可使用。供应商列表与目录弹窗均支持按分类（模型原厂、云平台、聚合平台、其他）、仅看套餐与协议筛选，列表页采用与模型页一致的左侧可折叠筛选栏（支持分类、仅看套餐、状态与协议组合筛选）并支持卡片与列表视图切换。

## 数据来源

Admin 通过 HTTPS 目录 API 导入、同步供应商和模型，并在路由编辑时提供供应商模型候选。默认读取[官网供应商目录](https://octafuse.dev/api/catalog/providers)、[官网模型目录](https://octafuse.dev/api/catalog/models)与[官网供应商模型映射](https://octafuse.dev/api/catalog/provider-models)。按厂商查询时先请求 `/api/catalog/models-by-vendor/{vendor}`，失败时从同一服务的完整模型目录筛选；`provider-models` 不可用时路由页「供应商模型名称」静默退化为手工输入。

官网分发的静态目录模板统一维护在本仓库的 [`catalog/`](../../../catalog/README.md)（`catalog/providers.json`、`catalog/models/*.json`、`catalog/provider-models/*.json`、`catalog/mcp-servers.json` 与 `catalog/vendors.json`），按贡献规则合入 `develop` 分支后自动同步至 [octafuse-website](https://github.com/OctaFuse/octafuse-website) 静态构建发布。管理后台的[本地厂商字典](../../../packages/admin/lib/model-vendors.json)用于下拉选项、名称显示和归一化。

供应商和模型的完整目录仅缓存在各 Admin 实例的内存中，默认有效期为 5 分钟，重启后清空。

- 缓存有效时，预览、导入和同步都可使用缓存。
- 缓存过期且刷新失败时，导入列表和同步差异预览仍可使用旧缓存。确认导入和应用同步会返回 `503`。
- 首次启动或重启后，如果目录 API 不可达，导入列表和同步差异预览也会返回 `503`。已保存的供应商仍可查看，目录相关字段会省略或显示为 `other`。已配置的模型和路由仍可正常处理请求。

内网部署可将 Admin 的 `CATALOG_BASE_URL` 设为镜像的 HTTPS 基础地址（例如 `https://catalog.example.com`）。镜像应提供 `/api/catalog/providers`、`/api/catalog/models` 和 `/api/catalog/models-by-vendor/{vendor}`，并建议同时提供 `/api/catalog/provider-models`（未提供时路由页「供应商模型名称」保持手工输入）与 `/api/catalog/mcp-servers`（供 MCP 服务页打开「MCP 服务目录」按需读取）。`CATALOG_TIMEOUT_MS` 和 `CATALOG_TTL_MS` 分别控制单次请求超时和完整目录缓存时长，默认值为 `3000` 和 `300000` 毫秒。以上变量均设置在 Admin 进程。使用 Compose 时见 [Docker 部署配置](../../operators/deployment/docker.md#gateway-admin-容器)。

## 预设请求头

供应商目录可在 `custom_params.<protocol>.headers` 中提供公开的默认请求头。导入卡片会显示这些值，确认导入时一并写入 `providers.custom_params`。之后可在「自定义参数」中编辑、添加或删除。手动新建、仅修改供应商类型或刷新目录缓存都不会自动写入预设。

| 供应商模板 | 上游协议 | 请求头 | 值 |
| --- | --- | --- | --- |
| OpenCode Go | `openai`、`anthropic`、`gemini` | `x-opencode-session` | `{{session_id}}` |
| Command Code | `openai`、`anthropic` | `CommandCode-Session-Id` | `{{session_id}}` |

模板保存变量原文，网关在转发时按[会话 ID 规则](../api/user.md#session-header)替换。供应商、路由和客户端的[请求头优先级](../api/admin.md#providers)保持不变。

维护目录时只为已有端点的协议声明 `headers`，头名忽略大小写且不能重复，值为可打印 ASCII 字符串。目录公开可读，禁止写入密钥或其他私密信息。网关不接受目录下发的 `body` 或 `force_override`。

发布前按下方[维护约定](#维护约定)运行跨仓检查，确认目录通过网关对[受保护头](../api/user.md#route-默认参数合并)和大小上限的校验。即使只有一条模板误填了 `Content-Type` 等受保护头，网关也会拒绝本次整份目录更新。

## API

- `GET /api/admin/providers/import/catalog`（内部 `/admin/providers/import/catalog`）：返回可导入摘要，**不含**密钥。每条 `id` 使用模板英文名，写库时另行生成 `providers.id`。
- `POST /api/admin/providers/import`（内部 `/admin/providers/import`）：请求体 `{ "ids": ["DeepSeek", "Volcengine Ark"] }`。请使用目录响应提供的 `id`。旧版数组下标会返回 `409`，调用方需重新加载目录。
  - **每次导入均新增** provider 行；`providers.id` 由服务端 `crypto.randomUUID()` 生成。
  - 新行的 `providers.kind` 写成该模板的英文 `name`。显示名 `providers.name` 按请求体 `locale` 取目录名称（`catalog.i18n.{zh,en,ja,ko}.name`）：`zh` 写中文，`ja` 写日文，`ko` 写韩文，其余语言写英文。未传 `locale` 按英文。目录介绍不写入数据库，列表按 `kind` 附带 `kind_labels` 与 `kind_descriptions`。**同一 `kind` 下同名**（忽略大小写）才自动追加 `(2)`、`(3)` 等后缀。不同模板可以共用同一个账号别名。数据库唯一约束是 `(name, kind)`，比较区分大小写。
  - 新行不含 API Key，须在 UI 中打开对应卡片并手动添加后方可用于上游调用。

### 与官方模板同步

已有账号可在供应商页点击「同步」，再点「查看并同步」。管理后台按 `providers.kind` 查找模板，确认后才更新选中的端点和请求头。可以只选请求头，保留自定义端点。

`GET /api/admin/providers/sync/diff` 按 `kind` 分组返回差异。`note`、`name`、`api_key` 和 `status` 不参与比对。「保留当前」不写入数据库，下次检查仍会显示差异。

- **请求头**按协议和头名逐项比较，忽略头名大小写。缺少的头默认「采用官方」。同名值不同的头默认「保留当前」，报告隐藏本地值。若之前填了固定会话 ID，可单独选择「采用官方」换成变量。只在本地存在的头、请求体和路由配置均保留。
- **端点**按协议比较 `base`、`auth` 和各能力地址。官方新增或变更的协议默认「采用官方」，按协议整体替换。本地独有的协议默认保留，选「采用官方」会移除该协议端点。
- **部署参数**中的 `YOUR_PROJECT_ID`、`YOUR_RESOURCE_NAME` 和 Vertex 的 `locations/global` 填为实际值后仍视为一致，`openai.azure.com` 与 Foundry 的 `services.ai.azure.com` 也视为等价。其他路径的变化仍会列出，更新时保留已填写的项目、资源名、区域和 Azure 主机。
- `kind` 已不在模板中（模板改名或下线）的 provider 会单独列出，可在面板里迁移到新 `kind`（只改 `kind`）。这是下方「改名必须带数据迁移」的运行时补救路径。

`POST /api/admin/providers/sync/apply` 的 `fields` 直接使用差异报告返回的 `key`。以下请求只补齐 OpenAI 协议下缺少的会话头。

```json
{ "items": [{ "provider_id": "...", "fields": ["headers.openai.added.x-opencode-session"] }] }
```

端点键使用 `endpoints.<protocol>`，请求头键使用 `headers.<protocol>.<added|changed>.<小写头名>`。服务端重新比对所选字段。预览后若已有人填入缺失的头，旧的 `added` 选择会跳过该项。若重新比对后到写入前有并发修改，当前账号更新失败，请刷新后再试。

认证与其它 Admin 路由相同，使用后台会话或具有 `providers.read` / `providers.write` 权限的 `Authorization: Bearer <ADMIN_API_KEY>`。

## 维护约定

1. **新增或维护模板**：依据 [CONTRIBUTING.md](../../../CONTRIBUTING.md) 的贡献规则，在本仓库向 **`develop`** 分支提交 PR 修改 `catalog/providers.json`，并按[本地开发](../local-development.md#8-目录模板与单测)运行 `npm run check:catalog` 校验。合入 `develop` 后由 `.github/workflows/sync-catalog.yml` 自动同步至 `octafuse-website/catalog/`（不触发 Gateway 发版），官网构建发布后 Admin 在缓存刷新时读取。
   - **主键与展示名分离**：顶层英文 `name` 会写入 `providers.kind` 和请求日志的 `provider_kind` 快照，同时作为额度适配器和供应商模型清单（`catalog/provider-models`）的键，属于稳定键：**改名必须带数据迁移**，不能只改模板。界面各语言展示名由 `catalog.i18n.{zh,en,ja,ko}.name` 提供，四种语言均必填且在同一语言内不可重名。
   - **分类与套餐标签**：每条模板必须声明 `category`（`model_vendor` 模型原厂、`cloud` 云平台、`aggregator` 聚合平台或 `other` 其他），由管理后台运行时根据 `providers.kind` 解析（不单独写入 `providers` 表；自定义与未匹配模板回退为 `other`）。仅用于官方套餐/订阅专用端点的预设（如 `Coding Plan`、`Token Plan`、`Agent Plan`、`Step Plan`、`Kimi Code`、`OpenCode Go`）附带 `"plan": true`，按量计费与套餐共用端点的预设不标记该字段。
   - **展示名命名约定**：展示名会在供应商列表、筛选器、请求日志与分析表格中共用，需保持简短易读。协议兼容性、接口形态、域名等技术细节写在 `description`，不塞进名称括号；中文名不中英双写品牌名；官方套餐保留原词（如 `Coding Plan`、`Token Plan`、`Agent Plan`、`Step Plan`）；国际入口统一后缀（中文用「国际」，英文用 `Intl`）。
   - **运行时展示与兜底**：管理后台对存活供应商展示其 `kind_labels`；对已删除供应商的历史日志与分析行，优先通过目录返回的 `kind_labels_by_kind` 字典将 `provider_kind` 快照映射为本地化展示名，目录中无匹配时回退原始 `kind` 值。分析表格的类型列按单行截断并保留悬停完整提示。同一类型下与已有账号别名撞车时，导入会自动加后缀。
2. **核对 endpoint**：以各云厂商**当前官方文档**为准；OpenAI 可分别配置 `chat`、`responses`、Images、Audio 等能力端点，DashScope 使用独立协议配置；Gemini Vertex 兼容聚合商写完整 `{model}` 前缀并设 `gemini.auth: "bearer"`（如七牛、ZenMux）；正式 Vertex 用项目级占位 URL（`YOUR_PROJECT_ID`），OpenAI 只配 Chat Completions（`.../endpoints/openapi/chat/completions`），原生 Gemini 配 `auth: "bearer"`，密钥栏贴 **GCP 服务账号 JSON**（不是 Vertex API Key）；Azure OpenAI 的 Base 用 OpenAI v1 路径 `https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1`，Foundry 主机 `*.services.ai.azure.com` 同一路径也接受；网宿新版统一网关用 `https://api.edgecloudapp.com/v2/llm`：OpenAI 写 `.../openai` 这个 base，Anthropic Messages 写完整地址 `.../anthropic/messages`（路径里没有 `/v1`），Gemini 写 `.../gemini/v1beta/models` 并设 `auth: "bearer"`；`description` 中可提示「以控制台为准」。
3. **占位密钥**：勿改为真实密钥写入仓库；占位串为 `PROVIDER_IMPORT_PENDING_API_KEY`（定义在 `@octafuse/core/db/provider-key-utils`）。
4. **Catalog 链接**：`catalog.links.platform` 为官网；`api_keys` 为密钥管理页（可省略）；`referral` 仅在有可确认的邀请/注册 URL 时填写，**不要**用邀请链接覆盖 `platform`。Admin 与 Website 的「点击前往」出站顺序为 `referral` → `api_keys` → `platform`。管理后台从目录读取链接，`providers` 表只保存模板类型。已保存 `kind` 时只取该模板的链接；`kind` 为 `__custom__` 时不附带链接；`kind` 仍为空时，才按模板名或 endpoint 签名推断。
5. **生效**：官网发布新目录后，管理后台会在缓存刷新时读取，已导入的端点需由管理员确认同步。

## 与模型导入的关系

- **模型**：[OctaFuse 模型目录](https://octafuse.dev/api/catalog/models) 与 `/admin/models/import/*`（含定价分支；预设 `id` 即 gateway `models.id`）。
- **Providers**：本目录 + `/admin/providers/import/*`（仅 endpoint 与元数据，**不含**定价；入库 id 随机生成）。

二者独立；导入 Provider 后仍需配置 **model_routes** 指向对应 `provider_id`。
