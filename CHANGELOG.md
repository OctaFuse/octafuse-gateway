# Changelog

## Unreleased

- 统一将公开静态目录（`providers.json`、`models/*.json`、`provider-models/*.json`、`vendors.json`、`mcp-servers.json` 与 `examples/`）收归 `octafuse-gateway/catalog/` 维护，提供统一校验脚本 `npm run check:catalog` 及合入 `develop` 自动同步至 `octafuse-website` 的工作流 `.github/workflows/sync-catalog.yml`，仅改 `catalog/**` 不触发发版。
- 统一管理后台 REST 服务与 MCP 服务页的视觉和目录交互：REST 服务页对齐顶部全局「调用记录」入口、两栏网格宽度、左侧双行目录卡片、`admin-content-panel` 卡片层级、详情头部图标操作（按 `logs.read` / `routes.write` 门控）、圆角生效价格卡片与分段文档标签，并将「接入地址」就近置于端点栏旁；两侧目录均移除冗余总数计数，MCP 侧同步去掉服务状态筛选下拉框并增强「添加服务」虚线卡片辨识度。
- 新增 MCP 远程服务静态目录并优化服务管理与审核流程：目录源文件维护在 `catalog/mcp-servers.json`，合并 `main` 后通过同步工作流发布至官网 `/api/catalog/mcp-servers`（支持 `CATALOG_BASE_URL` 镜像与 `GET /api/admin/mcp-servers/import/catalog`）。管理后台 MCP 服务页统一由左侧服务目录顶部的「添加服务」虚线卡片进入 MCP 服务目录（支持随时切换手动添加），预填远程地址、默认标识（冲突自动避让）、静态鉴权头键名/前缀、默认超时与上游 OAuth 推荐权限范围，并在保存前拦截未替换的占位符。同时优化服务详情页体验：左侧服务卡片更紧凑清晰、头部编辑与更多操作改为图标按钮并收拢服务级调用记录与默认测试连接、健康免鉴权服务不再在高级设置中展示 OAuth 授权入口、同步目录发现新增或变更条目时自动弹出审核框并将「启用全部新增」收入审核框内、首次待审核时默认折叠完整条目与价格设置列表。
- 接入百炼 `qwen-audio-4-asr`、`qwen-audio-4-asr-streaming` 与 `qwen-audio-4-tts`，沿用现有 DashScope 适配器，管理后台的适配器下拉可直接选到。`qwen-audio-4-tts` 另支持实时 inference 透传。转写接口能读取 4.0 放在响应顶层的结果。开启说话人分离时，Qwen-Audio 返回全部分句并标注说话人。`qwen-image-3.5` 走千问生图适配器，无需改配置。
- 修复 DashScope 原生生图透传少计费：2K 输出此前按默认价结算，参考图未计费。现在按上游返回的档位和参考图张数结算，与转换入口一致。模型定价配置了 `by_size` 或 `image.input` 时，走原生透传的扣费会相应增加。
- 升级 `ws`、`hono` 等生产依赖，修复已公开的安全通告（含 `ws` 处理 WebSocket 帧时的内存耗尽与事件循环阻塞问题）。
- [#408](https://github.com/OctaFuse/octafuse-gateway/issues/408) 优化 MCP 服务管理和客户端接入。「连接设置」按实际认证方式展示上游信息和连接测试结果，OAuth 服务不再显示空认证头。「目录与计费」集中展示同步结果、错误详情和重试入口。「客户端接入」可按服务范围和认证方式复制配置、查看验证步骤。已开启的 OAuth 管理面板默认收起。对外目录测试改为手动粘贴网关用户的 API Key，移除了无法读取密钥的选择入口。
- [#407](https://github.com/OctaFuse/octafuse-gateway/issues/407) MCP 服务支持上游 OAuth 2.0。管理后台在保存无凭据的上游地址后自动检测授权要求，也能识别查询目录时才返回的授权地址和权限范围。管理员授权共享账号后，网关按需续期，令牌轮换时保留进行中请求的会话。「删除服务」移至「编辑」旁的「更多」菜单，保留二次确认。断开或删除后网关会尝试撤销上游授权，无法确认时提示核对。升级需先执行迁移 `0044`，无需新增环境变量。上游凭据与静态鉴权头一样直接存入数据库，请妥善保护数据库和备份。
- 管理后台识别蚂蚁百灵（Ant Ling）：可选择该厂商并显示图标，导入 `ant-ling.com` 端点的供应商时自动归类。

## 2.25.0

### Minor Changes

- [#404](https://github.com/OctaFuse/octafuse-gateway/pull/404) [`75415f6`](https://github.com/OctaFuse/octafuse-gateway/commit/75415f6288cb62d81de9e04d8ffb76faef01210b) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.25.0 支持按协议同步供应商请求头、按实际权重预览路由分配，并按管理员隔离集成密钥。本次升级包含两项数据库迁移，使用旧脚本建库的 MySQL 用户还需安排重建。

  ### Proxy

  - **会话 ID 透传**（[#402](https://github.com/OctaFuse/octafuse-gateway/issues/402)）。供应商和路由的自定义请求头可以把整个值设为 `{{session_id}}`。网关优先使用客户端提供的有效会话 ID，否则根据用户、密钥和首条用户文本推算。缺少可用信息时生成随机 ID。
  - **多轮对话**。文本请求使用网关生成的 ID 时，客户端可保存响应头 `X-OctaFuse-Session-Id` 并在后续请求中回传。相同开场的不同对话建议从第一轮起分别指定 ID。
  - **模型列表**（[#384](https://github.com/OctaFuse/octafuse-gateway/issues/384)）。`GET /v1/models` 和 `GET /catalog/models` 只读取展示所需的数据，减少冷启动时的数据库往返和重复计算。
  - **音频理解**。`qwen-audio-3.1-understanding` 匹配 DashScope 原生透传，与 Flash 文件转写分开处理。

  ### Admin

  - **供应商请求头**。从 OpenCode Go、Command Code 等模板导入时，按协议写入预设请求头。已有账号可同步缺项，同名头默认保留手填值，也可逐项采用模板值。
  - **路由策略预览**（[#401](https://github.com/OctaFuse/octafuse-gateway/issues/401)）。系统配置用示例演示四种策略和主备切换。路由编辑页按当前优先级层的可用供应商和权重模拟请求分配，显示各目标的模拟请求数和策略继承来源。
  - **路由排序**（[#398](https://github.com/OctaFuse/octafuse-gateway/issues/398)）。同一优先级内，启用或停用渠道后卡片和列表位置保持不变。
  - **集成密钥归属**（[#388](https://github.com/OctaFuse/octafuse-gateway/issues/388)）。员工和内置 `administrator` 只能查看和管理自己的密钥，不同管理员可以使用相同的密钥名称。环境变量配置的超级管理员可查看全部密钥及明文，对员工密钥只能启用或吊销。
  - **权限校验**（[#396](https://github.com/OctaFuse/octafuse-gateway/issues/396)）。员工名下的密钥受其当前角色权限限制。停用员工后，这些密钥调用接口会返回 401。密钥的「最近使用」时间约每 60 秒更新一次，状态仍逐次校验。
  - **管理接口**。查询、修改和删除用户时复用已读取的用户记录，每次操作减少一次查询。
  - **表单与 JSON**（[#399](https://github.com/OctaFuse/octafuse-gateway/issues/399)）。统一后台表单和弹窗布局，供应商和模型弹窗切换标签时高度保持稳定。JSON 编辑支持格式化和即时校验，只读视图支持高亮和复制。
  - **模型同步**。采用官方价格前，弹窗提示对路由分时倍率的影响。
  - **登录与导航**（[#392](https://github.com/OctaFuse/octafuse-gateway/issues/392)）。登录页演示调用流程和三本账。侧栏底部显示当前账号、角色和退出按钮，桌面端版本号移至右上角。[/api/admin/me/permissions](https://github.com/OctaFuse/octafuse-gateway/issues/391) 增加 `displayName` 和 `roleName`。

  ### Core 与安全

  - **MySQL 并发扣费**（[#390](https://github.com/OctaFuse/octafuse-gateway/issues/390)）。修复同一用户的请求并发结算或钱包并发入账时可能发生的死锁，降低请求日志、扣费或入账因事务回滚而丢失的风险。
  - **MySQL 驱动**（[#394](https://github.com/OctaFuse/octafuse-gateway/issues/394)）。将 `mysql2` 升级至 3.27.0，修复启用 `NO_BACKSLASH_ESCAPES` 时的[文本查询参数转义风险](https://github.com/advisories/GHSA-f763-mv98-7rv9)。PostgreSQL 和 D1 不受该驱动问题影响。
  - **ElevenLabs 鉴权**。`xi-api-key` 已列为受保护请求头。网关会忽略自定义参数中的同名头，请移除旧配置并在供应商的 API Key 字段填写凭证。

  ### 文档

  - **调用与计费示例**（[#393](https://github.com/OctaFuse/octafuse-gateway/issues/393)）。中、英、日、韩四版 README 增加动画，展示网关如何记录模型和工具用量，并区分目录价、供应成本和用户扣费。

  ### 升级说明

  1. **备份并确认数据库类型**。从 v2.24.0 升级前先备份并验证可恢复性。旧脚本创建的 MySQL 库不会自动转换为 `utf8mb4_bin`，仅追加两项迁移无法完成转换（[#389](https://github.com/OctaFuse/octafuse-gateway/issues/389)）。请在独立新库用新版脚本建表，迁移并核验数据后再切换，保留原库以备回退。
  2. **先迁移，再部署**。D1、PostgreSQL 和 MySQL 均新增 [0042 活跃路由索引](https://github.com/OctaFuse/octafuse-gateway/blob/v2.25.0/docs/operators/migrations/0042-model-routes-status-index.md) 和 [0043 集成密钥归属](https://github.com/OctaFuse/octafuse-gateway/blob/v2.25.0/docs/operators/migrations/0043-admin-api-key-owner.md)。按编号顺序执行，确认 0043 成功后再启动新版 Admin。PostgreSQL 路由大表建议在低峰建索引。Docker 部署请统一使用 `v2.25.0` 的 migrate、proxy 和 admin 镜像。
  3. **核对存量密钥**。所有旧集成密钥归环境变量超级管理员，原调用仍可继续。员工看不到自己以前创建的密钥，停用员工也不会让这些旧密钥失效。需要按员工权限管理时，由员工新建密钥，切换调用方并验证后再吊销旧密钥。
  4. **回滚前先吊销员工密钥**。旧版 Admin 不校验归属，回退可能恢复已停用员工的密钥访问和原有权限。若要恢复名称全局唯一约束，先处理不同归属人的同名密钥。

## 2.24.0

### Minor Changes

- [#382](https://github.com/OctaFuse/octafuse-gateway/pull/382) [`6768b1b`](https://github.com/OctaFuse/octafuse-gateway/commit/6768b1b318c95a2b9d21e4131ee304eb31c83d4f) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.24.0 修复了长时间输出、并发传输和意外中断时的流式用量漏记问题，并改进了管理后台的仪表盘和路由编辑体验。

  ### Proxy

  - **长流记账**。有效的 SSE 内容会延长用量等待时间，持续输出的请求不再因超过原定时限而提前按零用量结算。若流停滞并触发记账超时，网关会保留已解析的用量。
  - **Anthropic Messages 用量**。网关保存首帧上报的输入和缓存 Token，后续按字段更新累计值。即使流中断或后续事件省略这些字段，已收到的用量仍可参与结算。
  - **并发文本解码**。每条流独立解码 UTF-8，避免字符跨数据块时出现乱码或漏记 Token。
  - **SSE 解析**。Chat、Responses、Messages 和 Gemini 均支持 `data:` 后省略空格，以及一个 JSON 对象分布在多行 `data:` 中的事件，减少用量漏记和响应未结束的误报。

  ### Admin

  - **仪表盘**。页头展示最近 60 秒的 RPM 和 TPM。核心指标标明对比时段和更新时间，成功率变化以百分点（pp）显示，可查看两期数值。
  - **用量与最近请求**。「Token 汇总」集中显示总量及输入、输出、缓存明细。近期请求和近期错误各显示最新 7 条，窄屏下金额保持单行显示。
  - **表单操作**。统一常用控件的尺寸、对齐和焦点样式。路由和请求日志中的树形多选支持按 Esc 返回触发按钮。
  - **路由编辑**。在供应商模型候选列表按 Esc 时保留编辑草稿。按 ↑ 重新打开长列表时，末项会滚动到可视区域并高亮。深色模式下的模型 ID 和搜索文字也更易辨认。

  ### 升级说明

  - 从 v2.23.0 升级无需新增数据库迁移，无需修改 API 调用或配置。
  - `USAGE_SAFETY_TIMEOUT_MS` 仍默认为 10 分钟。有效 SSE 内容可为记账续期，纯心跳不会续期。
  - 先前可能漏记的用量现在会参与结算。升级后建议抽查长流和中断请求的 Token 明细与扣费，尤其是标记为 `incomplete` 的请求。
  - 将 proxy、admin、migrate 镜像统一更新至 `v2.24.0`，滚动重启 proxy 和 admin。

## 2.23.0

### Minor Changes

- [#363](https://github.com/OctaFuse/octafuse-gateway/pull/363) [`5a1764e`](https://github.com/OctaFuse/octafuse-gateway/commit/5a1764e15b19f49c49889b8a0d63ded580efd788) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.23.0 统一重构了代理异常分类、故障转移、双层熔断与告警热配置，将上游超时与客户端取消（499）计费策略收口至管理后台热加载，统一 MiniMax 生图协议并新增 Nano Banana 3、Seedream 5.5、xAI Grok Imagine 等多模态适配，优化了管理后台请求去重与目录集成，并将运行时与三镜像升级至 Node.js 24。本版包含 1 条幂等数据迁移 0041，仅影响存在旧版 MiniMax 生图路由的环境。

  ### Proxy

  - **统一异常分类、故障转移与双层熔断热配置**：重构上游异常分类器（按 HTTP 状态码分桶优先 + 结构化码/模式匹配，防止 Gemini `429 RESOURCE_EXHAUSTED` 常规限流误判为额度耗尽）；风控响应跨 `400/403/422/451` 与 MiniMax `1027` 统一归一为 `400`（`upstream.content_filter`）；供应商鉴权/欠费故障（`401/402/403`）在故障转移耗尽后按入口协议输出脱敏 `503` JSON（`upstream.provider_unavailable`），真实原因仅记入请求日志与 P1 告警；补齐火山方舟/阿里云百炼/智谱等上下文超限模式，流式异常中断补写协议原生错误帧并增加全局 `500` JSON 兜底（`gateway.internal_error`）；通过 `system_config.CIRCUIT_BREAKER_POLICY` 与 `ALERT_WEBHOOK_POLICY`（30s 缓存热加载）支持 11 类异常独立配置故障转移开关、`max_switches`、`provider` / `user_model` 双层熔断、运行时一键重置与告警去重，并将熔断计数与故障转移开关解耦。
  - **上游超时统一热配置与客户端取消（499）策略**：将 LLM 流式三段超时（响应头 / 首包 / 空闲，原 `stream_first_event_timeout_ms` 合并入首包等待）与多模态/非 LLM 超时统一收口至 `system_config.UPSTREAM_TIMEOUT_POLICY`（30s 缓存热加载，优先级高于环境变量）；新增非 LLM 兜底环境变量 `IMAGE_TIMEOUT_MS`（默认 10 分钟）、`ASR_TIMEOUT_MS`（默认 2 分钟）、`TTS_TIMEOUT_MS`（默认 2 分钟）、`EMBEDDING_TIMEOUT_MS`（默认 60 秒），向量与语音合成现在超时返回 `504`、客户端取消返回 `499`；流式等待响应头超时统一返回 `504`（连接失败仍为 `502`）；支持按需配置文本流首个有效 SSE 事件前的客户端取消（499）行为（默认继续读取用量，可选立即取消且不计费，断开后等待上限默认 90 秒，取消本身不触发故障转移、熔断或告警）。
  - **长跑稳定性与错误响应保护**：修复上游错误响应体返回缓慢或过大时阻塞故障转移与客户端取消的问题；清除用量正常返回后的 LLM 用量兜底定时器（`usageSafetyTimeoutMs`）；修复熔断状态容量淘汰逻辑（改为按无生效冷却且闲置超 1 小时清理）且冷却计算不再计入已热关闭的规则。
  - **多模态生图与实时语音扩展**：统一 MiniMax 生图至 `minimax` 协议，新增 `POST /minimax/v1/images/generations` 与 `POST /minimax/v1/images/edits` 原生透传及 `minimax-image-generation` / `minimax-image-edit` OpenAI 兼容适配器（支持 MiniMax H3 Image / Highspeed、最多 16 张参考图与 100MB 上传、32,000 字符 prompt），旧版 `image-01*` 迁至 `images.generations.legacy`（`POST /minimax/v1/image_generation`）；新增 Gemini Nano Banana 3（8K 分辨率/预检、SVG 输出）、Doubao Seedream 5.5（透明底、1K 模板与图层字段）及 xAI Grok Imagine 适配；统一 `extra_body` JSON 展开，补齐 OpenAI Images 原生透传参数并将 `prompt` 上限放宽至 32,000 字符；ElevenLabs `scribe_v3_live` 改为走实时语音转写，不再命中文件转写 `scribe_*` 规则。
  - **公开模型列表币种与 CORS 预检兼容**：`GET /v1/models` 顶层新增返回当前 `billing_currency`；代理 CORS 预检改为按请求自动放行客户端声明的 `Access-Control-Request-Headers`，兼容浏览器跨域调用 Anthropic（`anthropic-version`、`anthropic-beta`、`x-api-key`）、Gemini（`x-goog-api-key`）及路由自定义透传头。

  ### Admin

  - **系统配置重组与策略可视化**：`/gateway/config` 重组为「基础与计费 / 路由与超时 / 异常策略 / 错误告警 / 维护模式」5 个一级标签；「异常策略」提供 4 套场景预设、11 类异常分组配置表（故障转移开关、最多切换次数、按需展开的冷却阶梯与作用域）及客户端取消（499）策略与顶部「立即重置内存熔断态 / 保存」固定操作区；「路由与超时」新增「上游超时配置」热配置卡片；「错误告警」支持 P1/P2/P3 分级与去重窗口；全局路由策略、计费币种与倍率改为页内直选。
  - **路由候选目录统一与新选项接口**：路由编辑弹窗的「供应商模型名称」候选改为由官网 `provider-models` 目录统一提供，按上游操作过滤并将匹配当前模型的条目置顶标注「推荐」（自定义或无清单供应商退化为纯手工输入），移除运行期直连上游 `/v1/models` 探测接口并新增 `/api/admin/routes/options` 接口；同步优化下拉高度与滚动条防抖动。
  - **请求去重、筛选同步与分析页刷新修复**：避免 React 严格模式首次加载重复查询，用户详情、MCP 服务与管理账号按需加载标签页，共享业务时区、计费币种与维护模式查询；供应商、模型、路由、请求日志和审计日志在浏览器内同步筛选参数，减少额外服务端组件请求；旧版调用记录、维护模式和员工管理链接改为 307 直跳；仪表盘与各分析页等待时间范围和业务时区就绪后仅查一次，下钻至请求日志时统一沿用当前统计起止时间；修复模型/供应商/用户用量页刷新后已展开明细误显无数据的问题；修正厂商字典中 Meta 的显示名并修复本地 `127.0.0.1` Next.js 开发热更新连接问题。

  ### 部署与文档

  - **运行时升级至 Node.js 24**：本地开发、CI 与代理服务、管理后台、数据库迁移三镜像统一升级至 Node.js 24（Alpine 3.23）。
  - **部署链路精简与文档完善**：Cloudflare 初始化完成后引导管理员在「系统 → 集成密钥」按需创建独立密钥，移除 `--show-master-key` 与旧启动脚本；移除 Zeabur 部署文档、示例环境变量与迁移脚本；新增 [Proxy 异常处理、熔断与告警策略矩阵](https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/developers/architecture/error-handling-matrix.md) 及流式计费/客户端取消文档，补充迁移 `0041` 运维说明并翻新多语言 README。

  ### 升级说明

  - **数据库迁移**：新增幂等数据迁移 **0041**（`packages/core/migrations-{d1,postgres,mysql}/0041_minimax_image_legacy_operation.sql`），将旧版 MiniMax `image-01*` 路由与入口迁至 `images.generations.legacy` 并统一未发布的 MiniMax H3 适配器名；未使用 MiniMax 生图路由的环境更新 0 行，存在存量 `image-01*` 路由时须在维护窗口内先执行 `0041` 再滚动升级同版本 Proxy / Admin。详见 [0041 迁移说明](https://github.com/OctaFuse/octafuse-gateway/blob/main/docs/operators/migrations/0041-minimax-image-legacy-operation.md)。
  - **运行时与配置变更**：源码部署或本地开发须先切换至 **Node.js 24.x** 再执行 `npm ci`；上游超时与异常/告警策略优先从 `system_config` 热加载，原有超时环境变量继续作为向后兜底，已合并的 `STREAM_FIRST_EVENT_TIMEOUT_*` 字段会被自动忽略；移除 Zeabur 部署支持与 `--show-master-key` 选项。
  - **兼容性影响**：向量（Embedding）与语音合成（TTS）原无上游超时，升级后超时将返回 `504`（默认 60 秒 / 2 分钟），长音频识别如需更久可在「系统配置 → 路由与超时」或 `ASR_TIMEOUT_MS` 调大；流式等待响应头超时由 `502` 改为 `504`；供应商鉴权/欠费故障在故障转移耗尽后改为返回协议原生脱敏 `503`（`upstream.provider_unavailable`）。
  - **建议操作**：备份数据库并执行 `0041`，随后将 `proxy` / `admin` / `migrate` 三镜像更新至 `v2.23.0` 后滚动重启；升级后抽查系统配置 5 个标签页、路由模型候选下拉、分析页刷新下钻与 `GET /v1/models` 响应。

## 2.22.0

### 视觉路由（图片请求）

- **聚合路由模型支持带图请求的视觉路由**：新增系统配置 `AUTO_VISION_MODE`（管理后台「系统配置 → 路由」可视化切换，30 秒缓存），控制聚合路由模型（多上游路由）如何处理携带图片的请求：
  - `route_filter`（默认）：带图请求只在具备视觉能力的上游路由中选择（按上游模型名判定：gemma / claude / gemini / gpt-4o / vl / omni / minicpm-v / internvl / llava / pixtral 等，排除 embedding / whisper / tts 等纯文本模型）；无可用视觉路由时返回 400 `gateway.no_vision_route`，不降级到纯文本路由。
  - `two_stage`：两段式调度——先调用视觉模型分析图片（强制非流式），将分析文本注入原请求后交文本模型加工（保持客户端原始流式设置）；仅对多路由聚合模型生效，单上游模型不受影响。视觉与文本两阶段 token 合并计入同一条请求日志（`usage` 各字段相加，`raw_usage` 保留两阶段快照）；视觉阶段失败或返回空分析时返回 502 `vision_error`。
  - `off`：不做特殊处理，带图请求在全部路由中正常分派。
  - 图片检测覆盖 OpenAI Chat Completions（`image_url`）、Anthropic Messages（`image`）、OpenAI Responses（`input_image`）三种消息形态；管理后台四语言文案齐全。实现见 `packages/proxy/src/services/request-image-detect.ts`、`two-stage-dispatch.ts`、`route-selection.ts` 与 `@octafuse/core/lib/auto-vision-mode`。
  - **视觉能力判定升级（三期）**：聚合模型在 `models` 表声明的 `input_modalities` 为权威判定（`@octafuse/core` 新增 `modelAcceptsImages`）；未声明模态的历史数据回退上游模型名推断，行为与之前一致。
  - **视觉路由健康度（三期）**：`two_stage` 视觉阶段失败计入 provider 熔断——5xx / 鉴权失败按既有分类熔断；视觉路由持续 400 或 2xx 空分析（内容过滤/静默失败）按 `server` 类补记，连续 3 次打开 10s 熔断窗口，避免带图请求反复打到坏掉的视觉上游；视觉阶段成功清零失败计数。
  - **分阶段计费明细（三期）**：`two_stage` 请求日志 `route_trace` 新增 `two_stage` 键，记录视觉 / 文本两阶段各自的 provider、上游模型名与 token 数；合并 usage 计费口径不变。详见 `docs/developers/reference/vision-routing.md`。

### 请求日志与数据分析

### Minor Changes

- [#336](https://github.com/OctaFuse/octafuse-gateway/pull/336) [`211b309`](https://github.com/OctaFuse/octafuse-gateway/commit/211b309795180d524a1560b848f7f243708c122e) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.22.0 为管理后台带来完整的角色与账号权限体系（RBAC），将请求日志与用量/可靠性分析查询彻底解耦业务表关联，并统一从官网加载模型与供应商导入目录、支持自动汇率换算与停用供应商快速测试，同时为自定义供应商引入可识别的几何图标与分析页定时刷新能力。本版有两条必须先于服务执行的新增迁移 0039 和 0040，分别用于 RBAC 表结构与请求日志 `provider_kind` 快照。

  ### Proxy

  - **请求日志记录供应商类型快照**：代理侧写入 `api_key_request_logs` 时同步落库 `provider_kind`（覆盖对话、图像、音频及实时语音等请求入口），删除供应商后历史日志与报表仍保留类型快照。

  ### Admin

  - **角色与账号权限体系（RBAC）**：管理后台新增「角色与账号」与「权限审计」模块，内置拥有全部后台权限的 `administrator` 角色，环境账号作为唯一超级管理员；权限矩阵按侧栏分组对齐并收拢为只读 / 读写两档，支持分段按钮、分组快捷操作与「仅看已授权」筛选，支持按权限子集约束自由创建分层子管理员角色。
  - **独立敏感明文权限与维护收口**：供应商（`providers.secrets.read`）、REST 服务（`rest.secrets.read`）、MCP 服务（`mcp.secrets.read`）与系统配置（`config.secrets.read`）各自独立控制敏感凭据明文查看，依赖所属模块读权限；业务 API Key 与集成密钥分别随 `user_keys.read`、`admin_keys.read` 返回明文；系统维护功能收口至「系统配置」并复用 `config.read` / `config.write`；调试台与模拟器改用 `routes.write`，导入目录改用 `providers.read` / `models.read`。
  - **日志与分析查询解耦及刷新控件**：D1 / Postgres / MySQL 三端请求日志与分析查询移除对 `providers`、`models`、`users`、`api_keys` 等表的跨表 SQL `JOIN`，改为应用层批量补全并支持按已删供应商的类型快照筛选；模型用量、供应商用量、用户用量和可靠性 4 个分析页新增手动与自动刷新控件（关闭 / 10s / 30s / 1m / 5m），同时修正 REST 与 MCP 服务报表归类并优化可靠性页表格排版与审计日志变更可视化。
  - **官网目录统一加载与汇率换算**：移除仓内模型与供应商导入模板副本，统一从官网目录加载（不覆盖已导入模型），官网目录新增 `minimax-m4` 模板并补齐腾讯云 TokenHub、百炼、月之暗面 / Kimi Code、小米 Token Plan、阶跃星辰等区域供应商的模型发现地址；模型导入与同步支持按 `system_config.USD_TO_CNY_RATE`（默认 `7`）自动换算缺失的 USD / CNY 刊例价并校验非法价格。
  - **供应商、路由测试与自定义图标**：路由「快速测试」与调试台支持直连测试停用中的供应商（线上代理仍严格隔离）；自定义（及未分类）供应商基于 ID 确定性生成高区分度对称几何徽标，新建或复制时支持实时预览与随机切换，保存后在供应商卡片、路由拓扑与粘性会话标识间保持一致；同步优化供应商卡片、模型卡片、MCP 工具列表及导入弹窗交互。

  ### 文档与维护

  - **部署与迁移文档**：更新 Cloudflare 首次部署指南，补充 Workers Free 部署步骤与管理后台包体积排查方法；补充迁移 `0039` 与 `0040` 的运维说明，D1 → Postgres 数据迁移脚本同步补齐 RBAC 相关表登记。

  ### 升级说明

  - **数据库迁移**：必须按顺序应用 **0039**（管理后台 RBAC 表结构、`admin_sessions.admin_user_id` 列及存量集成密钥旧权限名改写）与 **0040**（`api_key_request_logs.provider_kind` 可空列，D1 同步创建创建时间表达式索引），先于同版本 Proxy 与 Admin 执行；D1、Postgres、MySQL 均有对应脚本。详见 [0039 迁移说明](docs/operators/migrations/0039-admin-rbac.md) 与 [0040 迁移说明](docs/operators/migrations/0040-request-log-provider-kind.md)。
  - **配置变更**：无新增必填环境变量；目录汇率换算复用 `system_config.USD_TO_CNY_RATE`（默认值 `7`）。
  - **兼容性**：既有管理后台会话（`admin_user_id IS NULL`）升级后继续有效，仍按环境账号校验；存量集成密钥中的 `oauth.*`、`maintenance.*`、`analytics.read` 会在 `0039` 迁移时自动改写为新权限码，`playground.execute` 不再生效，需要时请改授 `routes.write`。
  - **建议操作**：先在维护窗口备份并依次执行 `0039`、`0040`，再将 `proxy` / `admin` / `migrate` 三镜像更新至 `v2.22.0` 后滚动重启；升级后抽查环境超管登录、角色权限矩阵、请求日志/分析页筛选与供应商导入目录。

## 2.21.0

### Minor Changes

- [#314](https://github.com/OctaFuse/octafuse-gateway/pull/314) [`5481e76`](https://github.com/OctaFuse/octafuse-gateway/commit/5481e76827b1ea3d50a5f6d850d8a5db10b4b8a5) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.21.0 让更多 MCP 客户端能直接接入：Gateway 的 OAuth 授权服务器支持机密客户端、手工签发凭据和更多客户端预设，发现地址与本机回调也补齐了兼容。供应商可以配置按协议分组的默认请求头和请求体，路由再单独覆盖。路由编辑器能直接从供应商拉取上游模型清单供选择，供应商和模型导入目录改为默认从官网加载，并支持按厂商筛选。管理后台新增登录失败锁定，路由配置界面整体重做，调试台和模拟器能查看上游实际请求。目录补上 Gemini 4 Neon、GPT-6.2 Astra / Sol、Hy4 flash 和 Qwen4 Max 正式版。本版有两条必须先执行的新增迁移 0037 和 0038，只新增可空列或带默认值的列，默认不改变现有行为。

  ### Proxy

  - **MCP OAuth 机密客户端**：动态注册支持机密客户端，注册时返回一次性可见的 `client_secret`。令牌与撤销端点支持 `client_secret_basic` 和 `client_secret_post`，机密客户端可省略 PKCE。需要用 HTTPS 元数据文档标识客户端（CIMD）时，可在 OAuth 卡片中开启，或设置 `MCP_OAUTH_CIMD_ENABLED=true`，默认关闭。
  - **MCP 客户端兼容性**：新增授权服务器发现地址 `/.well-known/oauth-authorization-server/mcp[/{slug}]` 和 `/mcp/.well-known/oauth-authorization-server`，资源元数据也可从 `/mcp/.well-known/oauth-protected-resource` 获取。`/mcp` 的 401 响应声明 `scope="mcp"`。本机 `localhost` 回调与 `127.0.0.1` 一样支持动态端口。注册被拒时可搜索 `registration rejected` 日志排查应用规则。
  - **供应商默认请求参数**：可按上游协议设置默认请求头和请求体，路由可单独覆盖，路由配置优先。受保护的请求头及 `model` 字段仍由网关管理。原生透传与 WebSocket 入口也会应用配置的请求头。
  - **Gemini 签名错误重试**：上游返回 `Corrupted thought signature` 时，网关会清理会话历史中的思考签名，并向同一上游重试一次。

  ### Admin

  - **权限管理界面** 侧栏将管理账号、角色管理和权限审计独立归入「权限」，「员工账号」更名为「管理账号」。优化角色、启停状态、版本和审计结果展示；管理账号与角色列表支持按启用状态筛选，以及每页 15 或 30 条的分页查询。
  - **员工与角色管理** 仅环境超级管理员可以为员工授予或移除具备权限管理资格的角色。员工不可给自己换角。角色仍绑定员工时会提示先解绑，分配角色时预选当前角色。管理后台启动保留存量员工绑定；角色丢失时不自动改绑，权限解析为空。角色编辑器校验特殊权限依赖，员工表单补充字段说明。员工或其角色停用时，登录返回通用凭据错误 `401`。
  - **角色编辑器** 按功能模块用下拉框配置许可。明文读取、OAuth 同意等独立许可在所属模块内单独选择。敏感配置权限旁的问号会显示所覆盖的配置和凭据字段。
  - **角色与权限审计** 角色编辑器明确显示特殊权限所需的最低基础权限。权限审计支持一键复制操作者 ID 和角色 ID。
  - **员工账号与后台权限** 增加员工登录、角色分配和权限审计，管理 API 统一按主体及功能许可校验。升级需执行 `0039` 增量数据库迁移，既有会话保留并按当前账号状态和许可校验。旧后台操作者由独立超管建立具名管理员账号。既有集成密钥按使用范围核对新增许可。读取已有业务 API 密钥明文改用 `GET /api/admin/keys/:id/secret`，需要 `user_keys.read` 和 `user_keys.secrets.read`。管理员可在后台创建员工、分配角色和重置密码，通过角色编辑器管理许可，并在权限审计页筛选授权变更。
  - **供应商模型候选**：路由编辑器点击“供应商模型名称”时，按所选供应商加载上游模型列表；已选供应商再次点击也可打开候选。下拉框内可按模型 ID 或展示名搜索本次取回、符合当前路由操作的全部候选；搜索文字不写入路由，长列表使用虚拟滚动。仍可直接输入任意 ID，或在请求失败后手工重试；无可用列表接口或缺少密钥时保持手工输入。刷新结果不落库，出站请求限定官方主机并限制响应大小、分页及耗时，服务端最多返回 1000 条候选。候选只辅助填写，不代表账号有调用权限。
  - **供应商和模型导入目录**：导入弹窗默认从官网目录加载，完整目录在缓存刷新后可见更新。模型导入新增「模型厂商」筛选，可与功能分类、搜索和生命周期筛选组合使用，每次按厂商查询都会请求该厂商的目录接口。供应商导入改用模板英文名作为稳定键，避免远端目录顺序变化导致误导入；携带旧下标的请求返回 `409`，重新加载目录后再选择即可。
  - **管理后台登录失败锁定**：同一来源或全局管理员账户在 30 分钟内连续 5 次登录失败后，新登录请求冷却 30 分钟；锁定响应提供剩余时间，登录页显示倒计时。计数只保存在管理后台进程内，进程重启后清空；现有会话、管理 API Key 和代理服务不受影响。
  - **Provider 自定义参数**：Provider 编辑弹窗新增「自定义参数」页签，可按协议配置默认请求头 / 请求体；调试台预览与线上请求使用同一套合并逻辑。
  - **供应商列表与卡片**：宽屏下在供应商名称右侧新增「启用状态」列，并排显示滑动开关和「已启用 / 已停用」文字。卡片压紧协议区，用启用数与总数展示关联路由，将密钥状态和操作分居页脚两侧，并突出待填密钥和无密钥状态。
  - **路由筛选与切换**：「总览 / 按模型」模式切换位于「路由配置」工具栏首行右侧。宽屏直接展示卡片或列表、布局模式、倍率和入口路径选项，窄屏统一收入「显示设置」。模型和供应商支持搜索、分组多选及逐项移除，筛选条件可通过链接分享，旧单选链接仍有效。切换卡片和列表会保留当前请求入口和路由组。当前筛选下有未接线模型时默认展开清单。工具栏移除了模型与路由总数以及「配置可用」汇总，组内仍显示可用数。
  - **路由配置**：可复制调用路径和模型 ID，悬停提示说明该 ID 用于发起调用。点击模型名称编辑模型，点击标题旁的加号为当前入口和路由组添加供应商。「按模型」的卡片和列表均可切换紧凑与平铺布局，浏览器会记住选择。平铺同时展开每个模型的全部请求入口、路由组和供应商；默认的紧凑布局左侧按「入口、分组、模型、粘性」排列，右侧展示路由，窄屏上下排列。两种布局共用紧凑样式的供应商卡片，首选与回退层按可用宽度排列，并排时用箭头指向回退层。启停开关位于供应商名称下方，权重、粘性绑定人数和请求参数位于上游模型下方，仅在路由组开启粘性时显示绑定人数。列表中的首选和回退层左侧显示优先级和可用数，点击右侧策略名称即可编辑。供应商停用时，在开关下方标注原因。
  - **路由价格**：卡片和列表始终逐行展示全部适用时段，用浅蓝底色和左侧竖线标出当前生效的时段，全时段路由只显示一行。可切换实际倍率与原始倍率，悬停或聚焦倍率可查看计算明细。
  - **请求参数与调试**：调试台按线上合并规则预览请求头和请求体，标明配置来自供应商还是路由，发送后展示服务端回传的上游请求。模拟器可对照输入 JSON 与网关请求，查看模型、路由组及鉴权来源。语言模型调用完成后，可按请求 ID 查看脱敏的上游快照和生效配置。
  - **OAuth 应用管理**：可为不支持动态注册的客户端手工签发固定凭据、重置密钥或删除客户端。回调规则支持子域通配和末尾 `*` 前缀匹配，具体地址优先。新增 Claude Code、Cursor、VS Code、Gemini CLI 和本地 MCP 客户端预设，并补充 WorkBuddy 回调域名。客户端列表 API 支持按 `registration_method` 筛选，并通过 `has_client_secret` 标明是否配置密钥，详见 [Admin API](docs/developers/api/admin.md)。
  - **MCP 目录审核**：同步后可逐项对比工具定义及参数结构的变化，接受、启用或跳过后继续审核下一项。支持批量接受定义变更、批量启用新增条目。批量接受接口为 `POST /api/admin/mcp-servers/:id/items/accept`。

  ### 目录与供应商

  以下输入和输出价格均按每百万 token 计。Gemini 和 GPT 的人民币目录价按美元刊例价 ×7 换算。完整规格、缓存价格及参数限制见官网[模型目录](https://octafuse.dev/zh/catalog/models/)。

  - **Gemini 4 Neon**（`gemini-4-neon`）：支持多模态输入，输入、思考与输出共享 1M 窗口，同步输出默认 64K。输入 $3，输出 $15，隐式缓存 $0.15。思考默认 `high`，不支持关闭，传入 `minimal` 或 `thinking_budget` 会返回 400。
  - **GPT-6.2 Astra / Sol**（`gpt-6.2-astra`、`gpt-6.2-sol`）：支持 1.05M 上下文、128K 输出。Astra 输入 $8、输出 $40，Sol 输入 $2、输出 $10。输入超过 272K 时，输入与缓存价翻倍，输出价为 1.5 倍。工具调用须使用 Responses API，两款模型均不接受 `reasoning.effort=none`。
  - **Hy4 flash**（`hy4-flash`）：支持 1M 上下文、约 64K 输出。国内输入 ¥0.5、输出 ¥2，国际输入 $0.07、输出 $0.281。目录价未计入截至 2026-11-30 的 TokenHub 五折优惠。`hy4-preview` 已标记于 2026-12-07 下线。
  - **Qwen4 Max**（`qwen4-max`）：正式版支持 1M 上下文、128K 输出，默认思考档为 `high`。国内输入 ¥10、输出 ¥30，国际输入 $1.5、输出 $4.5。`qwen4-max-preview` 的目录价已与正式版对齐，官方预览期至 2026-11-25。
  - **OpenCode**：Zen 和 Go 的导入模板分别使用 `https://opencode.ai/inference` 和 `https://opencode.ai/inference/go`，预填 Chat、Responses、Anthropic Messages 和使用 Bearer 鉴权的 Gemini 生成端点。已有供应商如需切换，须手动更新地址。
  - **Modelink**：新增七牛云 AI 海外接入模板（`api.modelink.ai`），预填 OpenAI Chat、Responses、Images 生成与编辑、Anthropic 及 Vertex 兼容的 Gemini 端点。中国大陆继续使用「七牛云 AI」模板（`api.qnaigc.com`）。

  以上目录更新不会自动覆盖已导入的模型，也不会自动挂路由。

  ### 升级说明

  - **数据库迁移**：必须应用 **0037**（OAuth 客户端凭据字段）和 **0038**（供应商 `custom_params` 可空列），先于同版本 Proxy 与 Admin 执行；D1、Postgres、MySQL 都有对应迁移，只新增列，已有数据不变。步骤与回退见 [0037 迁移说明](docs/operators/migrations/0037-oauth-client-credentials.md) 和 [0038 迁移说明](docs/operators/migrations/0038-provider-custom-params.md)。
  - **配置变更**：新增可选的 `MCP_OAUTH_CIMD_ENABLED`（默认关闭）。Admin 的供应商 / 模型导入目录默认从 `https://octafuse.dev` 加载，新增可选的 `CATALOG_BASE_URL`、`CATALOG_TIMEOUT_MS`、`CATALOG_TTL_MS`，详见 [Docker 部署配置](docs/operators/deployment/docker.md)。
  - **兼容性**：Admin 进程需要能出站访问 HTTPS 的目录站点。内网或离线部署升级前，请把 `CATALOG_BASE_URL` 指向可访问的目录镜像，镜像需提供 `/api/catalog/providers`、`/api/catalog/models` 和 `/api/catalog/models-by-vendor/{vendor}`，否则导入弹窗无法加载目录。携带旧下标的供应商导入请求返回 `409`，刷新目录后重新选择。管理后台登录失败达到阈值后会被锁定 30 分钟，自动化脚本若用错误密码重试，会触发锁定。OpenCode 已有供应商的地址不会自动更新。
  - **建议操作**：先执行 0037 和 0038，再把 proxy / admin / migrate 三镜像更新到同一版本后滚动重启。升级后抽查 MCP 客户端授权、供应商自定义参数、模型候选下拉和导入弹窗。

## 2.20.0

### Minor Changes

- [#293](https://github.com/OctaFuse/octafuse-gateway/pull/293) [`6549f16`](https://github.com/OctaFuse/octafuse-gateway/commit/6549f16613430408f66848409aecb6790eaad027) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.20.0 让 Gateway 自己成为 MCP 的 OAuth 授权服务器：把 Gateway 的 MCP 服务对外提供时，用户不用填 Key，直接用你业务系统的账号登录授权即可访问，授权状态也不再需要业务系统保存。Web Search、Web Fetch、Web Deep Search 三个 REST 工具新增 DeepSeek 引擎。请求日志合并了原来的「调用记录」，并支持按类型、模型、供应商多选筛选。管理后台的仪表盘、MCP 服务、REST 服务等页面继续打磨，目录补上 Gemini 4 Hydrogen、Gemini 4 Carbon、Qwen4 Max Preview 和 MiniMax H3 Image。本版有一条必须先执行的新增迁移 0036，只新增表和可空列，默认不改变现有行为。

  ### Proxy

  - **内置 OAuth 授权服务器**：设置 `MCP_OAUTH_ISSUER` 后，Gateway 直接为 MCP 客户端提供授权：元数据发现（RFC 8414）、客户端动态注册（RFC 7591）、授权、令牌（含刷新令牌轮换与重放检测）、撤销，以及内置的 API Key 确认页。业务系统只需提供登录与同意页（填 `MCP_OAUTH_CONSENT_URL`），并用带 `oauth.consent` 权限的集成密钥把用户的同意或拒绝回传给 Gateway；不填则使用内置确认页。清空 `MCP_OAUTH_ISSUER` 立即回到外部授权服务器模式，默认行为不变。切换步骤见[迁移说明](docs/operators/migrations/0036-oauth-authorization-server.md)。
  - **DeepSeek 工具引擎**：Web Search、Web Fetch、Web Deep Search 新增 `deepseek` 引擎，对接 DeepSeek 独立 Search / Fetch API。在管理后台「REST 服务」页为对应工具配置 DeepSeek 供应商、填入 API Key 并保存，再在「使用状态」列启用即可，对外接口与计费方式不变；Deep Search 通过 `need_content` 一次请求取到正文。DeepSeek 的查询词最长 128 个字符，超出部分由 Gateway 截断；域名白名单 / 黑名单在能放进查询词时以 `site:` / `-site:` 下发，放不下则多取结果后本地过滤。上游刊例价为每千次成功请求 $0.75，请在计费规则中自行设置标准价与倍率；Gateway 对空结果仍按次计费。

  ### Admin

  - **MCP 服务 · OAuth 应用与授权**：OAuth 卡片支持内置 / 外部 / 关闭三种模式。新增「应用」目录：客户端按回调地址（及可选的名称关键字）归属应用，按应用汇总用户数、实例数与授权，支持启停、编辑、删除和整应用撤销，并提供 ChatGPT、Claude、Codex、豆包、WorkBuddy 预设；旧授权显示为「未归属」，授权列表新增「可续期」状态。Admin API 新增 `/api/admin/oauth/*` 与权限 `oauth.read`、`oauth.write`、`oauth.consent`（同意页只需最后一项）。
  - **MCP 服务 · 工作区与客户端接入**：服务目录与详情分栏，保留目录审核、批量启停、计费与连接测试；客户端接入按 API Key 与 OAuth 2.0 分类，集中展示范围选择、配置示例与授权管理，接入文档直接展开。OAuth 关闭时仅展示状态与配置。服务、视图和接入范围随地址恢复，兼容旧链接。
  - **MCP 服务与 REST 服务 · 计费规则**：两者统一为行式布局，标准价、用户倍率、供应倍率各占一行，右侧即时显示单位和计算后的用户收费、供应成本。
  - **REST 服务**：按生效概要、供应商与计费、接入文档三个区域组织。接入文档集中展示统一 URL、参数、响应和可复制的 cURL，并提供通用、OpenAI Responses / Chat Completions、Anthropic Messages 的 Agent 工具定义格式。供应商列表在使用状态列单选切换，配置弹窗仅编辑与保存；未保存修改或缺少凭证时禁止启用，切换影响提示更明确。
  - **请求日志 · 合并调用记录**：「调用记录」并入「请求日志」，侧栏新增「日志」分组收纳请求日志与审计日志。工具调用行直接显示工具名、引擎与查询摘要。原 `/gateway/tools/invocations` 地址带着原有筛选跳转到请求日志，REST 服务、MCP 服务与模拟器的入口同步指向新位置。
  - **请求日志 · 类型、模型与供应商筛选**：三个筛选都改为两级多选，勾选项取并集。类型分模型（LLM、图像、ASR、TTS、向量）与工具（各 REST 工具、各 MCP 服务）；模型按厂商分组，供应商按类型分组，可勾选整组或其中几个，面板内可搜索，选中项逐项列出并可单独移除。筛选之间联动：只选某几类模型时模型筛选只列这几类，范围里只有工具调用时模型、供应商、协议、路由组不可用。`GET /api/admin/request-logs` 新增 `kinds`（如 `kinds=model:image,tool:web-search,mcp:docs`）、`model_ids`、`model_vendors`、`provider_kinds` 参数，`provider_ids` 上限由 10 个放宽到 30 个。
  - **请求日志 · 详情与展示**：工具调用详情按调用概览、请求、响应、记账展示：REST 工具列出引擎、请求参数与结果，MCP 工具列出服务、上游工具、调用参数与返回内容块；失败时顶部给出错误原文与排查方向，可直接打开对应工具配置或 MCP 服务。请求与响应区域统一使用右上角「预览 / 原始数据」切换，保留原始数据复制。用量与状态展示更清晰：LLM 按非缓存输入展示，图片区分参考图与生成图，音频按秒或字符展示，倍率格式统一。支持可选的自动刷新（10 秒、30 秒、1 分钟、5 分钟），新日志滑入并高亮，阅读列表时先提示新日志。
  - **仪表盘**：补充费用关系、首响应与请求耗时 P95、故障转移、异常供应商及错误构成；支持等长时段对比、带时间范围的日志下钻和实时吞吐（RPM、TPM）。默认关闭的自动刷新让指标、趋势、排行和近期活动同步更新，数字平滑过渡；排行与近期活动各展示 6 条，完整记录通过分析与日志入口查看。
  - **模型与路由**：模型编辑弹窗按基础、定价、路由、元数据组织；定价表修复控件对齐与档位文案，音频 Token 模式完整展示全部档位，切换计费模式保留未保存草稿。金额与倍率统一样式：金额保留币种与精度，倍率使用独立标识，计费计算本身不变。路由页移除重复入口，筛选按宽度分级展开。
  - **导航、模拟器与接入地址**：导航统一使用「模型」「工具」，调试台与模拟器归入「测试」分组。模拟器顶部按模型与工具切换，切换保留连接与密钥并清除旧响应。Admin 新增运行时变量 `GATEWAY_PROXY_URL`，REST 文档、模拟器及 MCP 接入共用默认 Proxy 地址，支持浏览器覆盖与恢复默认，兼容旧地址；Docker 与 Worker 部署模板同步。
  - **筛选、刷新与登录页**：用户、API Keys、请求日志及审计日志按内容区宽度展开常用条件，缩放保留已选项与键盘焦点。路由粘性与维护状态使用统一的定时刷新控件，默认关闭，手动开启后记住频率。管理登录页重新排版，补充密码显隐、错误提示与登录进度，适配手机与四种语言。

  ### 目录与供应商

  - **Gemini 4 Hydrogen**：新增 `gemini-4-hydrogen`（2026-11-12）。上下文 1M，同步最大输出 64K，输入含文本、图像、音频、视频和文件。输入 $1.50 / 输出 $7.50 / 每百万 Token（整个 1M 窗口统一），隐式缓存读取 $0.075；思考档位 low、medium、high、xhigh，默认 high。人民币价为美元刊例 ×7 的占位价；官方未公布退役日期。
  - **Gemini 4 Carbon**：新增 `gemini-4-carbon`（2026-11-10）。上下文 1M，同步最大输出 64K。按 Standard 刊例价记录（输入 $4 / 输出 $20，隐式缓存读取 $0.20）；官方限时折扣请在路由计价配置中设置供应商折扣。思考档位 low、medium、high，默认 medium，不能关闭。
  - **Qwen4 Max Preview**：新增 `qwen4-max-preview`（2026-11-11）。上下文 1M，最大输出约 393K，输入含文本、图像和视频。仅在 Token Plan 订阅提供，官方尚未公布刊例价，价格暂按 `qwen3.8-max` 对齐，正式版发布后更新；`retired` 记 2026-11-26。
  - **MiniMax H3 Image**：新增 `minimax-h3-image` 与 `minimax-h3-image-highspeed`（2026-11-10），按官方 Token 刊例计费。国际区标准版文本输入 $2.3、图像输入 $1.5、图像输出 $3.8；高速版 $2.3 / $3 / $7.6（每百万 Token）。中国区按官方人民币：标准版 ¥15 / ¥10 / ¥25，高速版 ¥15 / ¥20 / ¥50。官方限时折扣不写入目录价格。路由的上游模型名分别填 `MiniMax-H3-Image` 与 `MiniMax-H3-Image-Highspeed`。
  - **GPT Image 2 退役日期**：`gpt-image-2` 写上 OpenAI 公布的停服日 2027-02-10，不影响路由与计费。

  以上目录更新不会自动覆盖已导入的模型，也不会自动挂路由。

  ### 运维

  - **Node 运行时安全修复**：升级 `@hono/node-server` 至 2.1.8，修复请求路径反斜杠解析及异步 WebSocket 升级期间连接重置的漏洞，并统一直接与 MCP SDK 间接依赖版本。

  ### 升级说明

  - **数据库迁移**：必须应用 **0036**（内置 OAuth 授权服务器），先于同版本 Proxy 与 Admin 执行；D1、Postgres、MySQL 都有对应迁移，只新增表和可空列，步骤见[迁移说明](docs/operators/migrations/0036-oauth-authorization-server.md)。
  - **配置变更**：新增 `MCP_OAUTH_ISSUER` 与可选的 `MCP_OAUTH_CONSENT_URL`，`MCP_OAUTH_ISSUER` 为空时行为与升级前一致；新增可选的 Admin 运行时环境变量 `GATEWAY_PROXY_URL`。
  - **兼容性**：`/gateway/tools/invocations` 跳转到请求日志并保留筛选。`GET /api/admin/request-logs` 新增的参数都是可选的，原有参数照常可用。调用 `/api/admin/oauth/*` 的集成密钥需要授予 `oauth.read`、`oauth.write` 或 `oauth.consent`。DeepSeek 引擎对空结果仍按次计费，启用前请先设置计费规则。
  - **切换到内置授权服务器**：升级后默认不启用。每个部署区需单独完成门户同意页、应用预设、集成密钥和反向代理转发后再切换；切换后旧授权会在访问令牌过期后失效，用户需要重新授权。
  - **建议操作**：先执行 0036，再把 proxy / admin / migrate 三镜像更新到同一版本后滚动重启。升级后抽查请求日志的新筛选、工具调用详情和 MCP 服务页。

## 2.19.0

### Minor Changes

- [#280](https://github.com/OctaFuse/octafuse-gateway/pull/280) [`d4afa8a`](https://github.com/OctaFuse/octafuse-gateway/commit/d4afa8a6f4bb463b5636dcafc6e0e938bd23fcd4) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.19.0 重做了管理后台的界面与交互：统一视觉风格，重新组织路由、模型、供应商、日志、用户与 REST / MCP 服务等页面，并修复一批查询与跳转问题。目录补上 Claude Fable 5.2、智谱 GLM-5V-Turbo、混元 HY4 和 GPT Image 2.6，更新腾讯云 TokenHub 模板，并校正若干模型的上下文与退役日期。本版没有数据库迁移；Proxy 与 Core 只有 Qwen-Audio 语音合成适配器匹配和 Command Code 额度查询两处改动。

  ### Admin

  - **界面与交互**：统一浅灰工作区、白色面板和黑色主操作，优化标题、筛选、表格及状态层次，功能区充分利用可用宽度。编辑、详情、导入、定价和确认弹窗统一布局与键盘焦点，适配窄屏、四种语言及减少动态效果。登录页与导航统一使用蓝青色 Octafuse 标识，补齐标签页与触控图标。
  - **导航与配置**：语言切换移至右上角文档入口左侧，侧栏底部仅保留版本；集成密钥归入「系统」，权限按资源分组。配置按基础设置、路由与计费、通知、维护模式分区，旧维护地址和 OAuth 地址分别跳转至对应设置与 MCP 授权区。
  - **维护设置**：改为状态条与铺满可用宽度的单列表单，集中展示时长、提示文案和影响范围；维护中可查看预计恢复时间、预览客户端提示、延长或结束维护。预计时长须为正整分钟，且不会自动结束维护；状态独立加载，切换标签保留草稿。
  - **仪表盘与分析**：概览卡片同排等高，补充输入、输出及缓存读取 Token 汇总；无请求时成功率显示「待统计」。模型、供应商、用户用量及可靠性页面突出摘要和明细，时间范围随地址恢复；用量下钻保留筛选，历史活动标明时间口径并按请求 ID 定位日志。
  - **供应商与模型**：导入和新建集中到标题区，精简状态、协议、类型及价格展示；供应商按账号、协议、凭证和关联路由组织信息，模型支持名称、ID、厂商及标签搜索。协议端点、价格和关联路由可直接打开对应设置。目录更新入口统一为「同步」，先比对再确认应用，结果集中展示，移除重复状态；模型导入合并名称与 ID，向量模型仅显示输入单价，未配置的定时定价默认收起。
  - **路由**：按模型区分请求入口、路由组、供应商与费用对比，启停状态及供应商停用原因归入账号信息；低频筛选、倍率、路径和粘性刷新偏好收进弹窗。配置可用性按当前筛选计算，与实时健康明确区分；图像和语音单位按实际计费配置展示，保留拓扑优先级与故障切换语义。
  - **调试台与模拟器**：整理连接、目标、请求和响应布局，详情、密钥筛选及实际请求按需打开。目标列表支持键盘选择，发送期间锁定模拟器连接与目标；切换目标或工具时清除旧结果。图像编辑路由默认使用 `edits`，媒体请求支持套用模板，模拟器保留真实计费与日志提示。
  - **用户与 API Keys**：列表聚焦身份、状态、额度和配置，用户完整 ID 移入详情。新建密钥支持搜索已有用户，保留手填 ID 与外部身份匹配；密钥默认掩码展示，额度直达用户计费设置。用户表单按需展开可选项，补齐邮箱、身份、额度及 JSON 校验，详情减少重复汇总并提供密钥与使用记录跳转。
  - **请求与审计日志**：常用筛选与高级条件分层，时间选择支持业务时区、单边范围及不限时间。请求列表突出结果、模型、用户、用量、耗时与费用，金额后保留计费和成本倍率；详情保留上游尝试、请求体变化、毛利和记账审计。审计列表展示事件、身份和额度变动摘要，详情查看前后值及原始快照；保留多选筛选与默认排除逐次扣费，增加扣费快捷范围和关联记录跳转。
  - **REST 与 MCP 服务**：精简筛选、凭证、地址及计费展示，保留金额倍率，接入说明按需打开。REST 配置集中连接、计费、测试与启用操作，支持还原修改，保存仅提交当前服务。MCP 详情按目录、连接、审核及管理组织，可直接打开当前服务的接入指南；返回页面时恢复客户端分区与授权展开状态。

  ### 问题修复

  - **查询与跳转**：修复日志默认日期、清空时间后重载及历史错误下钻的时间边界，避免过期查询覆盖当前结果；修复调用记录查询覆盖、MCP 下钻范围丢失及历史身份筛选，模拟器默认路由组的日志跳转显式使用 `default`。
  - **状态与错误处理**：修复维护轮询覆盖写入结果、模拟器自动生成的 `task_id` 被误判为手动编辑；密钥筛选保留当前选择。REST 与 MCP 加载失败提供重试或错误反馈，OAuth 配置加载成功前禁止写入。
  - **日志兼容性**：上游 HTML 错误在列表收敛为摘要，完整内容保留在请求详情；审计详情兼容缺失快照及非对象扩展数据。
  - **控件与弹窗**：统一下拉箭头的居中与右侧留白，移除重复箭头；补齐折叠说明的键盘导航、用户活动详情的关闭及滚动布局，可靠性指标避免单位断行，表单补齐未保存草稿退出确认。

  ### 目录与供应商

  - **Claude Fable 5.2**：新增 `claude-fable-5-2`（2026-11-09），上下文 1M、同步最大输出 128K，输入支持文本、图片与文件。标准刊例价为输入 $8、输出 $40、5 分钟缓存写入 $10、缓存读取 $0.20 / 百万 tokens；不含 Fast 模式（$16 / $80）与 Batch 半价。人民币价为美元刊例 ×7 的占位价。不写入退役日期（官方只给出不早于 2027-11-09 的下限）。已导入的模型不会被覆盖，导入也不会自动挂路由。
  - **智谱 GLM-5V-Turbo**：新增 `glm-5v-turbo`，上下文 200K、最大输出 128K，输入为文本、图像、视频与文件，输出文本；官方注明不支持同时理解文件、视频和图像。人民币刊例取自 BigModel「视觉理解」表：输入长度 [0, 32K) 为输入 ¥5、输出 ¥22、缓存命中 ¥1.2 / 百万 tokens，≥32K 为 ¥7 / ¥26 / ¥1.8；缓存存储限时免费，不写入刊例。Z.AI 定价页没有该模型的美元刊例，目录不写 `pricing.usd`，也不借用 `glm-5-turbo` 的美元价。
  - **Gemini 2.5 退役日期**：`gemini-2.5-pro` 与 `gemini-2.5-flash` 写上 Gemini API 公布的停服日 2026-12-01，该日起请求分别自动改路由到 `gemini-3.8-flash` 与 `gemini-3.5-flash-lite`；`gemini-2.5-flash-lite` 官网未公布停服日，不写 `retired`。`gemini-4-argon` 与 `gemini-3.8-flash` 的最大输出仍为 64000。只记官方停服日，不影响路由与计费。
  - **腾讯云 TokenHub 模板**：按量模板改用广州 `tokenhub.tencentmaas.com`，支持 Chat、Responses、Embeddings 和 Anthropic Messages；个人版 Token Plan 使用 `/plan/v3` 与 `/plan/anthropic`，补充 Responses。通用套餐与 Hy 套餐共用地址及 `sk-tp-` Key；英文类型名不变，新加坡站 `tokenhub-intl.tencentmaas.com` 需单独配置。
  - **混元 HY4**：新增 `hy4` 正式版（2026-11-04），上下文 1M、最大输出 64K，支持文本与图片输入；TokenHub 原生支持 Chat、Responses、Anthropic Messages。刊例价沿用 `hy4-preview`：每百万 Token 输入 ¥6、输出 ¥18、缓存命中 ¥0.3（美元 $0.834 / $2.501 / $0.042）。2026-12-31 前的 TokenHub 五折活动不计入目录价格。
  - **GPT Image 2.6**：新增 `gpt-image-2.6-flare` 与 `gpt-image-2.6-sunburst`（2026-11-04）。刊例价沿用 GPT Image 2.5：文本输入 $5、缓存 $1.25，文本输出不计费；图像输入 $8、缓存 $2、输出 $30，均按百万 Token；人民币价为美元 ×7 的占位价。仅支持 Images API，不可作为 Responses 或 Chat Completions 的主模型。
  - **Command Code 额度**：补充月度包含额度，优先读取 `monthlyCreditsGranted`，缺失时按本账期已消耗额度与剩余额推算；重置时间取订阅周期结束。订阅或用量查询失败不影响余额、5 小时及每周窗口展示。
  - **退役日期**：补充 `gpt-image-1.5`、`gpt-image-1-mini` 的官方停服日 2026-12-01，以及 `qwen3.5-plus` 的 2027-01-19；不将渠道套餐下线或“不早于”日期记为正式退役。
  - **上下文修正**：MiniMax M2.5、M2.7、M2.7 Highspeed 的上下文与最大输出统一为 200000；`hy4-preview`、豆包 Seed 2.1 Pro / Lite（260915）及 MiMo V2 Pro、V2.5 Pro、V2.5 的上下文统一为 1000000，按 K = 1000、M = 1000000 记录。MiniMax M3 与 M3.1 Flash 的 1M / 512K 保持不变。

  以上目录与模板更新不会自动覆盖已导入的模型或供应商。

  ### Core

  - **Qwen-Audio 语音合成**：`dashscope-tts-qwen-audio` 及 DashScope `audio.speech` / `audio.speech.stream` 透传均支持 `qwen-audio-3.1-tts-next` 与 `qwen-audio-3.1-tts-plus`，预设计费不变。

  ### 文档

  - **OpenAI 生图文档**：补充 2.6 的 `complexity`、`svg` / `gif` 与 GIF 帧参数；作为客户端额外字段转发，不写入路由默认值。`edits` 的 markup 文件暂不转发。

  ### 升级说明

  - **数据库迁移**：无。自 v2.18.0 以来 `packages/core` 的迁移目录没有新增文件，D1、Postgres、MySQL 均不需要执行迁移。
  - **配置变更**：无新增或改名的环境变量与 `system_config` 键。
  - **兼容性**：管理后台的维护页与 OAuth 配置入口合并到新的「配置」和「MCP 服务」分区，旧地址会跳转到对应位置。已导入的模型与供应商不会被新目录覆盖；Claude Fable 5.2、GLM-5V-Turbo、混元 HY4、GPT Image 2.6 需手工导入并配置路由。`gemini-2.5-pro` 与 `gemini-2.5-flash` 在 2026-12-01 起由 Google 自动改路由，请提前检查相关路由。
  - **建议操作**：更新 proxy / admin / migrate 三镜像到同一版本后滚动重启。升级后抽查路由、请求日志、调试台和模拟器，确认新界面下的筛选与跳转符合预期。

## 2.18.0

### Minor Changes

- [#267](https://github.com/OctaFuse/octafuse-gateway/pull/267) [`471dbb0`](https://github.com/OctaFuse/octafuse-gateway/commit/471dbb02f57eab0c68572f7230834169004a7fbd) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.18.0 让第三方 MCP 客户端使用独立的 OAuth 访问令牌，并可以在后台查看和解绑路由粘性绑定。流式超时不再把上游的注释心跳当成有效输出。目录补上 GPT-6.1 Terra 和百度云模型服务 V2 的导入模板。

  ### Proxy

  - **MCP OAuth**：新增 `GET /.well-known/oauth-protected-resource`，以及 `/mcp`、`/mcp/{slug}` 后缀形式。`/mcp*` 的 401 带 `WWW-Authenticate: Bearer resource_metadata="…"`。授权服务器地址来自 `system_config.MCP_OAUTH_AUTHORIZATION_SERVER`；未配置时不暴露元数据，401 行为不变。维护模式下元数据仍可读取。
  - **OAuth 访问令牌**：第三方 MCP 凭证存入 `oauth_access_tokens`，前缀 `oat_`，只存哈希，默认 1 小时过期，只能访问 `/mcp` 与 `/mcp/*`。用于其它入口返回 403 `gateway.scope_denied`。过期或撤销后 `/mcp*` 返回 401，并带 `error="invalid_token"`。请求日志里 `api_key_id` 为空，`oauth_access_token_id` 指向令牌，按令牌所属用户扣费。`sk-` Key 在 `/mcp*` 的行为不变。
  - **MCP 请求**：`/mcp*` 拒绝 JSON-RPC 批量数组，返回 400 `gateway.invalid_request`。`tools/call` 遇到空 202、缺少 `result`、响应 id 不符，或工具结果不符合 MCP 结构时，按上游失败处理且不扣费。`resources/templates/list` 返回空列表。
  - **流式超时**：首包、空闲和首事件计时只认带内容的 SSE 事件，注释心跳和空行不再续命。`STREAM_FIRST_EVENT_TIMEOUT_MS` 未配置或为空时为 60 秒，配成 `0` 关闭。`STREAM_FIRST_EVENT_TIMEOUT_ROUTE_GROUPS` 为空时作用于全部路由组。后面还有未熔断候选时，首事件超时以 524 换路由；最后一个候选改由首包超时兜底。`STREAM_HEADERS_TIMEOUT_MS` 默认 60 秒：等不到上游响应头就换下一个候选；最后一个候选至少等满首包上限，全部失败返回 504。
  - **Gemini 签名**：Gemini 原生入口收到 `Invalid thought signature` 的 400 时，清洗历史签名并对同一上游重试一次。没有可处理签名或其他 400 保持原有行为。
  - **故障转移日志**：补充候选序号、Provider、上游目标、失败类别、熔断状态和错误摘要。`timing_metadata.attempts` 增加 `target_id`、`failure_kind` 和 HTTP 失败摘要。客户端错误响应不变。

  ### Admin

  - **OAuth 访问令牌**：`/api/admin/oauth-access-tokens*` 支持签发、轮换、筛选、按应用统计、撤销和清理。入口在「MCP 服务」页的折叠区，以及用户详情 API Keys 页签下方。请求日志身份栏显示「OAuth 应用：名称」。权限沿用 `user_keys.read` / `user_keys.write`。
  - **授权登录**：「MCP 服务」页可开关 OAuth，并保存 `MCP_OAUTH_AUTHORIZATION_SERVER`。空字符串表示关闭；其余必须是 https 源，本机开发允许 http localhost。接入指南可切换到 OAuth，给出免 Key 的登录步骤，并提示授权服务器是否已配置。
  - **粘性绑定**：「Provider 粘性」分为配置、分布、明细、其他。有效期提供 1 小时（默认）、2 小时、6 小时和自定义。`GET /api/admin/routes/pools/:poolId/sticky/bindings` 列出有效绑定，可按 Provider、邮箱或用户 ID 筛选，并逐条解绑。点击粘性数字直接打开对应 Provider 的明细。批量失效只作用于本路由池，粘性开关和有效期不变。
  - **路由列表**：按可用宽度使用上下或左右分区。宽屏保留名称、模型、配置摘要的层级，状态、权重、粘性和参数分开排列。
  - **目录与模板**：新增 `gpt-6.1-terra`。Standard 短上下文为每百万 token 输入 $1、输出 $5，缓存读取 $0.05、30 分钟缓存写入 $1.25；输入超过 272K 时整单按长上下文计价（输入 $2、输出 $7.5，缓存读取 $0.10、30 分钟缓存写入 $2.50）。人民币价为美元刊例 ×7 的占位价。新增百度云模型服务 V2 的广州、新加坡、加利福尼亚、法兰克福模板。广州只含对话。其余三地另含图片和 Gemini 文本、生图。不含向量、音频和视频。与百度千帆分开，地域 Key 不能混用。已导入的模型和供应商不会被覆盖。

  ### 运维

  - **生产依赖**：Next.js、OpenNext、Hono、Zod 与 MySQL 驱动等生产依赖已升级。Admin 镜像不再复制已不安装的 `denque`。

  ### 升级说明

  - **数据库迁移**：必须应用 **0034** 和 **0035**。0034 为 `route_pool_sticky_bindings` 增加可空列 `affinity_key`。0035 新增表 `oauth_access_tokens`，并为 `api_key_request_logs` 增加可空列 `oauth_access_token_id`。D1、Postgres、MySQL 语义一致。详见 `docs/operators/migrations/0034-sticky-binding-affinity-key.md` 与 `docs/operators/migrations/0035-oauth-access-tokens.md`。
  - **发布顺序**：先备份。执行 0034，再执行 0035，然后滚动更新同版本 Proxy 与 Admin。0034 未执行时，新版粘性写入会失败；请求仍会路由，但这次不记录绑定。0035 未执行时，新版请求日志写入会失败。旧版 Proxy / Admin 可以配合已迁移的库。
  - **兼容性**：`MCP_OAUTH_AUTHORIZATION_SERVER` 默认未配置，OAuth 发现保持关闭。`sk-` 仍可访问 `/mcp*`。`/mcp*` 不再接受 JSON-RPC 批量数组。流式首事件超时在路由组配置为空时作用于全部路由组；只在 `default` 组灰度过的部署，升级后范围会扩大。配成 `0` 可关闭首事件超时。
  - **旧绑定**：已有有效绑定继续使用。用户信息在后续成功调用续期时补全，补全前显示为「未记录用户」，不需要回填。
  - **配置不自动改写**：已导入的模型价格和供应商不会被新目录覆盖。GPT-6.1 Terra 与百度云模板需要手工导入并配置路由。
  - **建议操作**：升级后确认 0034、0035 已应用。需要第三方 MCP 登录时再填写授权服务器，并抽查一条粘性绑定明细。

## 2.17.0

### Minor Changes

- [#247](https://github.com/OctaFuse/octafuse-gateway/pull/247) [`158764c`](https://github.com/OctaFuse/octafuse-gateway/commit/158764cf3c66650f7c2d2755dc20235e756cfc80) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.17.0 可以在维护窗口拒绝新的推理请求，并按供应商、模型、用户等维度汇总请求日志。DashScope 语音转换路由按系列拆开。目录补上 Kimi K3.1 Pro、Qwen-Audio 3.1 和网宿导入模板。D1 迁到 Postgres 的切换工具可以在当前表结构上跑完。

  ### Proxy

  - **维护模式**：开启后，推理入口返回 503，错误码 `gateway.maintenance`，带 `Retry-After` 和 `X-OctaFuse-Maintenance: 1`。拒绝发生在鉴权之前，不写请求日志、不扣费、不占 RPM。`/health` 仍返回 200，并附 `maintenance: true`。模型列表、`/v1/me`、`/catalog` 等只读接口照常。错误体随入口协议给出。各 Proxy 进程缓存 5 秒，读配置失败时放行。见 `docs/operators/maintenance-mode.md`。
  - **向量响应头**：`POST /v1/embeddings`、Gemini embed，以及上游非 2xx 错误体，在重新封装时去掉 `Content-Encoding`、`Content-Length`、`Transfer-Encoding` 和 `Connection`。聊天等非流式 JSON 响应同样处理，避免把已解压的正文再当成 gzip。
  - **DashScope 语音适配器**：CosyVoice 仍用 `dashscope-tts-speech`。Qwen-Audio 3.0 / 3.1 语音合成改用 `dashscope-tts-qwen-audio`。异步文件转写拆成 Qwen3、Qwen-Audio、Fun-ASR、Paraformer 四个转换适配器。透传仍是 `passthrough`。
  - **Qwen-Audio 3.1 用量**：同步识别、文件转写、inference 实时识别和 SpeechSynthesizer 读取上游 token 用量。`qwen-audio-3.1-realtime-plus` 与 `qwen-audio-3.1-tts-next` 仍未接入。

  ### Admin

  - **维护模式**：后台「系统 → 维护模式」和 `GET` / `PUT /api/admin/maintenance`。可选同时冻结 Admin 写接口（默认开启；维护开关、集成密钥、调试台除外）。权限为 `maintenance.read` / `maintenance.write`，不包含在 `config.*` 里。状态存 `system_config.MAINTENANCE_MODE`。维护期间所有页面顶部显示红色横幅。
  - **请求日志汇总**：新增 `GET /api/admin/request-logs/summary`。可按 `provider`、`model`、`user`、`provider_key`、`route_group`、`status` 任意组合汇总请求条数、Token 和金额。区间为半开毫秒区间。无筛选时不得超过 31 天。老版本没有这个路径，调用方收到 404 应回退到分页明细。
  - **MySQL 前缀筛选**：请求日志列表带 `model_id_prefix` 时，不再把 `ESCAPE` 子句当成未闭合字符串。
  - **路由时段价格**：计费规则里每个文本模型时段都可以展开本时段价格明细，包括「全部时段」和未命中窗口时的「其他时段」。
  - **可靠性与用户用量**：供应商质量和按模型对比供应商增加有效首 Token 列。展开用户后的模型明细增加缓存命中率、首 Token 和平均上游，并去掉平均计费/请求。
  - **路由列表**：按可用宽度切换表格、左右分栏和紧凑纵向布局。供应商表格最大宽度 1280px。请求入口可以在完整路径和单行省略之间切换，并记住选择。
  - **目录与模板**：新增 `kimi-k3.1-pro`、`kimi-k3.1-pro-highspeed`、Qwen-Audio 3.1 五个预设、`qwen-image-2.1-turbo`，以及网宿 AI 网关导入模板。Kimi K3 补上 5 分钟缓存写入价。`kimi-k2.5` 标为 2026-08-31 退役，只影响展示和筛选。MiniMax M3 改为官网标准现价。`minimax-m3.1-flash` 替换预览条目。上下文和最大输出按 K=1000、M=1000000 写入。已导入的模型和供应商不会被覆盖。

  ### 运维

  - **D1 → Postgres 切换工具**：`scripts/db/cutover/` 能在当前表结构上迁移、对账。补上 `search_path`、漏迁的表，以及时间戳按 UTC 解释。新增只读 `--check`、日志尾部 `--since`、删除 Postgres 中 D1 已不存在的行的 `--prune`。无 schema 迁移。已在非 UTC 机器上迁移过的数据需要重新同步。见 `docs/operators/migrations/d1-postgres-cutover.md`。

  ### 升级说明

  - **数据库迁移**：必须应用 **0032** 和 **0033**。0032 改写能对上系列的 DashScope 语音转换路由；对不上的 `dashscope-asr-file-async` 留在库里，直到改成新适配器才重新可用。0033 只加请求日志索引 `(provider_id, created_at)`。D1、Postgres、MySQL 语义一致。详见 `docs/operators/migrations/0032-dashscope-audio-adapters.md` 与 `docs/operators/migrations/0033-request-log-provider-index.md`。
  - **发布顺序**：先备份。执行 0032，再执行 0033，然后滚动更新同版本 Proxy 与 Admin。0032 之后，旧进程不认识新的适配器名。0033 不改列，新旧版本都能读写；Postgres 大表可在低峰先手工 `CREATE INDEX CONCURRENTLY` 同名索引。
  - **兼容性**：维护模式默认关闭。公开推理接口在开启后返回 503。向量和部分 JSON 响应不再带上游的压缩和长度头。请求日志汇总是新路径。
  - **配置不自动改写**：已导入的模型价格、Kimi K2.5 路由和 MiniMax M3.1 预览行不会被新目录覆盖。新模型与网宿模板需要手工导入或改路由上的上游模型名。
  - **建议操作**：升级后确认 DashScope 语音路由的适配器已经拆开，抽查一条请求日志汇总，并在需要冻结写入时先打开维护模式。若之前用非 UTC 机器跑过 D1 → Postgres 迁移，重新同步时间戳。

## 2.16.0

### Minor Changes

- [#231](https://github.com/OctaFuse/octafuse-gateway/pull/231) [`897eea6`](https://github.com/OctaFuse/octafuse-gateway/commit/897eea661a9d267fc3d5493349dc29140410a53b) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.16.0 重点接入 ElevenLabs 语音（文件与实时），并把 DashScope、MiniMax、火山方舟的原生路径对齐官方 SDK。管理后台可以按列表管理供应商、模型和路由；模型与供应商介绍改为静态目录，库内原介绍列改为运营备注。

  ### Proxy

  - **ElevenLabs 文本转语音与语音转写**：新增 `elevenlabs` 协议。原生透传 `POST /elevenlabs/v1/text-to-speech/{voice_id}`（含 `/stream`、`/with-timestamps`、`/stream/with-timestamps`）和 `POST /elevenlabs/v1/speech-to-text`，额外接受 `xi-api-key`。OpenAI 兼容入口由 `elevenlabs-tts`、`elevenlabs-asr-file` 转换。合成按字符、转写按秒计费；`quota_exceeded` 改写为 402，并发或系统忙改写为 429。不含音色管理、配音、音效和音乐。详见 `docs/developers/architecture/elevenlabs-audio.md`。
  - **ElevenLabs 实时 WebSocket**：新增 `GET /elevenlabs/v1/text-to-speech/{voice_id}/stream-input` 与 `GET /elevenlabs/v1/speech-to-text/realtime`。升级前完成鉴权、模型类型、余额和选路由。用量由网关估算（合成按字符，转写按音频字节折算秒数），`usage_source` 标为 `estimated`。只做会话前余额检查。
  - **厂商原生路径对齐官方**：DashScope、MiniMax、火山方舟改为 `/{厂商}` 加官方路径。DashScope WebSocket 拆成 `/dashscope/api-ws/v1/inference` 与 `/dashscope/api-ws/v1/realtime?model=`。旧路径 `/v1/dashscope/*`、`/v1/minimax/*`、`/v1/volcengine/*` 及旧实时入口保留为过渡别名。协议与计费不变。
  - **402 故障转移**：上游 402 与 401、403 一样切换下一供应商，熔断 5 分钟并告警。MiniMax `1008` 与 ElevenLabs `quota_exceeded` 走这条路。最后一个候选仍返回 402。
  - **流空闲超时对下游可见**：超过空闲或首包阈值时写入协议原生错误事件（`code` 为 `stream_idle_timeout`），不再干净关流。阈值、记账与请求日志不变。
  - **Node 实时连接**：握手同包到达的上游首帧先缓冲再回放；校验失败的 WebSocket 升级先恢复读取再发关闭帧，客户端立即收到原因。

  ### Admin

  - **列表与弹窗**：供应商、模型、路由默认使用列表，可切回卡片。供应商和模型弹窗可搜索并单条或批量删除关联路由，清空引用后才能删除；后端拒绝仍有路由的模型删除。供应商密钥默认显示首尾，清空并保存会移除密钥，省略字段保持不变。端点分为全能力（只填 Base）与部分能力（多选后逐行填写）。
  - **路由展示**：可用配置用绿色侧条和「可用」标记；自定义参数单独成列；倍率可在「实际倍率」和「原始倍率」之间切换。这些只影响展示。
  - **模型现役 / 退役**：按静态目录可选 `retired` 日期筛选和展示，不落库，不影响路由与计费。导入弹窗默认只显示现役。
  - **介绍与备注**：迁移 0031 把 `models.description`、`providers.description` 改名为 `note`（已有内容保留为运营备注）。导入和同步不再把目录介绍写入数据库。`GET /v1/models` 与 `GET /catalog/models` 不再返回 `description`，也不返回备注。
  - **界面语言**：日语和韩语补齐侧边栏、模型目录介绍和供应商模板名称。导入按当前界面语言写入名称；已经导入的记录不会被改写。
  - **额度查询**：ElevenLabs 查询官方订阅 credits；Command Code 查询 `GET /alpha/billing/credits`。Command Code 模板补上 Responses。
  - **目录与模板**：新增 Open Design、金山云星流（国内与国际）、MiniMax M3.1 Flash Preview；豆包 Seed 目录更新。超算互联网、金山云、Command Code、Open Design 使用官方图形标志。缺少当前币种价格的目录行不可导入。Grok 三个模型补上按美元 ×7 的人民币占位价。

  ### 升级说明

  - **数据库迁移**：必须应用 **0031**（`models.description`、`providers.description` 改名为 `note`，已有内容保留；D1、Postgres、MySQL 语义一致）。详见 `docs/operators/migrations/0031-catalog-notes.md`。
  - **发布顺序**：先备份，用 v2.16.0 migrate 镜像或对应脚本执行 0031，再滚动更新同版本 Proxy 与 Admin。先更新应用、后改列名时，读写 `note` 会失败。
  - **兼容性**：公开模型接口不再返回 `description`。厂商旧路径仍可用，但是过渡别名。流空闲超时现在会向下游写错误事件。管理后台保存供应商时，显式空密钥会清空密钥。
  - **配置不自动改写**：ElevenLabs、Open Design、金山云星流需要手工导入或填写端点。已导入的供应商和模型不会被模板覆盖。MiniMax M3.1 Flash Preview 的价格是 M3 刊例占位，且上游目前只接受 M Plan 或 MiniMax Code 的订阅 Key。若干新增人民币价是美元 ×7 占位，不是官方人民币刊例。
  - **建议操作**：迁移后抽查一条 ElevenLabs 合成或转写、一条厂商原生路径，并确认模型与供应商备注还在、公开接口不再带介绍字段。

## 2.15.0

### Minor Changes

- [#217](https://github.com/OctaFuse/octafuse-gateway/pull/217) [`0d19dd8`](https://github.com/OctaFuse/octafuse-gateway/commit/0d19dd822f54b491e1271b90f73fe7c9149164d5) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.15.0 重点新增 MCP 聚合入口与向量 Embeddings 支持。管理员可以接入远程 MCP 服务，通过 `/mcp` 向 Agent 提供统一工具目录并按调用计费；OpenAI 与 Gemini 向量请求现在可以走同一套路由、故障转移和记账。模型与供应商页新增与官方目录 / 模板的手动同步，ASR / TTS 模型类型也被拆分得更清晰。

  ### Proxy

  - **模型列表按 ASR / TTS 过滤**：`GET /v1/models` 的 `kind` 新增 `asr`（语音识别）与 `tts`（语音合成），`kind=audio` 保留为两者的兼容别名。音频入口（MiniMax T2A、DashScope 语音合成与文件转写）会分别提示「模型类型不符」与「缺少音频计费」。无需数据库迁移。
  - **向量 Embeddings**：新增 OpenAI 兼容 `POST /v1/embeddings`，以及 Gemini 原生 `POST /v1beta/models/{model}:embedContent` / `:batchEmbedContents`，均走现有路由池、故障转移、限流与记账，请求体原样透传（Gemini batch 会改写每个 `requests[].model`）。向量模型以 `output_modalities` 含 `embedding` 标识，仅按输入 token 计费（OpenAI `usage.prompt_tokens`，缺失回退 `total_tokens`；Gemini `usageMetadata.promptTokenCount`），上游无 usage 时不计费。默认 `GET /v1/models` 不含向量模型，新增 `kind=embedding`。供应商新增 `embeddings`（OpenAI）与 `models.embed`（Gemini）端点能力。无需数据库迁移。关闭 #113。
  - **MCP 聚合入口**：`POST /mcp` 把管理员接入的远程 MCP 服务聚合成一个无会话 Streamable HTTP 服务，`POST /mcp/{slug}` 只暴露单个服务。工具、提示词和资源清单来自已审核快照；只有 `tools/call` 计入三本账和请求日志（`provider_id=octafuse-mcp`）。当前计费收敛为 request：每次成功工具调用固定计 1 单元，支持标准价 × 用户/供应倍率，用户倍率为 0 时免费；调用前检查余额，上游失败不扣费。计费 JSON 保留版本、模式、标准价、倍率和模式配置，后续扩展模式无需数据库迁移。`GET /v1/tools/pricing` 增加已启用 MCP 工具的 `mcp` 段，含计费单元与单价。
  - **请求追踪**：聊天、消息和 Responses 的响应返回 `X-OctaFuse-Request-Id`，与请求日志主键一致，成功和失败都会带上。请求日志额外记录消息结构摘要（按角色汇总字段名和 content part 类型），不记录消息正文。

  ### Admin

  - **模型类型拆分 ASR / TTS，判定规则收敛**：Models、Routes、调试台、模拟器的 Kind 由「音频」拆成「语音识别（ASR）」与「语音合成（TTS）」，新建 / 编辑模型直接选这两项，不再有二级「音频能力」开关；旧链接的 `?kind=audio` 落到 ASR。Kind 的判定统一为 `resolveModelKind`（有效的音频计费模式优先，其次按模态签名兜底，全模态 LLM 仍判为 LLM），Admin 与 Proxy 不再各写一套。保存模型时若计费模式与模态互相矛盾（如 TTS 但输出不含 `audio`）会被拒绝。判定规则见 `docs/developers/reference/model-kinds.md`。无需数据库迁移。
  - **向量模型支持**：模型、路由、供应商、调试台、模拟器、请求日志均新增 `embedding` 类型。模型表单只保留输入价；供应商可覆盖 `embeddings` 与 `models.embed` 端点；调试台与路由快速测试提供 OpenAI / Gemini 向量请求模板，并展示向量个数、维度和用量。静态目录新增 OpenAI（`text-embedding-3-small` / `-large` / `ada-002`）、Google（`gemini-embedding-2` 文本输入价）和阿里云（`qwen3.7-text-embedding`、`text-embedding-v4`）预设；人民币价除阿里云外为美元 × 7 的占位换算。供应商导入模板中，官方文档确认提供 OpenAI 兼容 embeddings 的供应商补上了 `openai.endpoints.embeddings`：火山方舟、阿里云百炼（国内 / 国际）、腾讯混元、百度千帆、智谱 GLM、Google Gemini、Mistral、SambaNova、Together、Fireworks、DeepInfra、Novita、Cohere、NVIDIA NIM、OpenRouter、Vercel AI Gateway、SiliconFlow（国内 / 国际）、Ollama；官方不支持或未核实的（Z.AI 国际站、BytePlus、MiniMax、Qwen AI Platform 等）未写入。全能力的 OpenAI Base（OpenAI、Azure OpenAI、ZenMux）和 Gemini Base 模板会自动派生向量端点。
  - **Gemini 4 Argon 目录**：静态目录新增 `gemini-4-argon`。价格按 2026-12-01 起的 Standard 刊例写入（输入 $4 / 输出 $20 / 每百万 Token，缓存读取 $0.20），不含 2026-11-30 前的入门价。上下文与长解码上限为 1,048,576 Token，同步默认输出 65,536 Token 写在介绍中。输入含文本、图像、音频、视频和 PDF。只支持隐式缓存，缓存写入价留空。`gemini-4-barium` 没有官方刊例，未入库。人民币价仍是美元 × 7 的占位换算。
  - **模型与官方目录同步**：模型页右上角的「检查官方更新」按钮手动触发检查（不会自动运行），结果以 toast 和按钮旁的状态文字显示；有差异时顶部出现提示条，对应模型卡片出现「有官方更新」图标。「与官方目录同步」面板按厂商分组，逐项并排对比显示名称、厂商、上下文窗口、最大输出、介绍、发布日期、输入输出模态和价格（价格按当前计费币种的官方目录价逐项对比），每一项可选「采用官方」或「保留当前」，可单个模型同步或批量同步。官方目录未给出的字段不会被清空；价格影响计费，默认保留，应用前显示涉及的启用路由数。标签、元数据、路由及路由价格覆盖不会被修改，无需数据库迁移。
  - **Azure OpenAI 导入模板**：官方 Base 改为 OpenAI v1 路径 `https://YOUR_RESOURCE_NAME.openai.azure.com/openai/v1`。Foundry 控制台的 `https://YOUR_RESOURCE_NAME.services.ai.azure.com/openai/v1` 视为同一模板。仍使用不带 `/v1` 的旧地址会提示更新；采用官方时保留已填写的资源名和当前主机。
  - **供应商与官方同步**：供应商页右上角的「检查官方更新」按钮手动触发检查（不会自动运行），结果以 toast 和按钮旁的状态文字显示；有差异时顶部出现提示条，卡片和筛选栏同步出现「有官方更新」标记。「与官方同步」面板按供应商类型分组，逐项并排对比介绍与各协议端点（新增、变更、仅本地有），每一项可选「采用官方」或「保留当前」，可单个账号同步或批量同步，应用前显示涉及的启用路由数。模板里的部署占位符换成实际值后不再提示更新（Vertex 的 `YOUR_PROJECT_ID` 与默认区域 `global`、Azure OpenAI 的 `YOUR_RESOURCE_NAME`），采用官方时保留已填写的项目、资源名和区域。官方模板改名或下线后遗留的旧类型会单独列出，可迁移到新类型。API Key、启用状态和供应商名称不会被修改，无需数据库迁移。
  - **Tools 导航**：原「配置」改为 REST 服务，MCP 服务紧随其后，调用记录同时包含 REST 服务与 MCP 服务的调用，并可按来源和服务筛选。
  - **REST 服务**：REST 服务页改为服务列表，可按名称、标识或工具类型搜索，并按工具类型和状态筛选；每行显示配置状态与计费方式，点击后在弹窗中完成接入、启用、计费设置和测试。计费与 MCP 共用标准价、用户倍率和供应倍率，使用紧凑的收费方式切换、倍率输入和价格预览；搜索类按请求计费，AI 检测按可配置的字符单元计费；用户倍率为 0 时免费并记录供应成本。旧价格兼容，新规则存入现有 JSON，无需数据库迁移。
  - **MCP 服务**：可接入远程 MCP、测试连接、同步目录、审核新增和说明变更、启停条目，并为服务或单个工具设置计费规则（统一的标准价与倍率编辑器，即时展示单次收费与供应成本；价格设置集中在计费规则中）。上游地址和鉴权头默认脱敏。服务列表支持搜索、状态筛选与刷新，目录列同时显示已启用数量和上次同步时间，同步失败以红色标出；服务详情按目录管理与连接设置分区，目录条目可按类型、状态和关键字筛选，并可批量启用 / 停用，新增条目默认停用、审核后再启用。创建与编辑弹窗分为连接设置与高级设置，已有认证头留空保留原值，关闭未保存的表单会先确认。请求日志可按 MCP 调用筛选。
  - **MCP 配置导入**：新建或编辑服务时，可粘贴远程地址或常见客户端 JSON，自动填入地址和静态请求头。计费规则与超时仍在表单里确认。本地进程、旧版 SSE 和 OAuth 不会被导入。
  - **MCP 接入指南**：MCP 服务页新增「接入指南」按钮，弹窗内填写 Proxy 地址并选择全部服务或单个服务，即可复制 Cursor、VS Code、Claude Code、Codex 的配置和 curl 验证命令。示例只含 `<YOUR_API_KEY>` 占位符，Proxy 地址与「对外目录测试」共用。
  - **MCP 对外目录测试**：MCP 服务页新增「对外目录测试」弹窗，填写 Proxy 地址与用户 API Key（可按邮箱筛选并选择已有 Key）后，实际请求 Proxy 的 `/mcp` 或 `/mcp/{slug}`，查看 Agent 实际获得的目录与响应结构；支持原始 JSON 与按服务分组两种视图，可复制响应和 cURL（复制的命令使用 Key 占位符）。仅查询目录和协议能力，不执行工具调用。
  - **请求日志**：可按请求 ID 精确筛选，用来从客户端错误直接定位到对应日志。
  - **仪表盘**：「需要关注」和「近期请求」的时间显示完整的年月日和时分秒（按业务时区），跨天的记录不会再被误认成今天；修复切到 Token 页签时曲线和 Y 轴不显示、图表空白的问题，输入、输出和缓存读取三条曲线能正常绘制。
  - **界面一致性**：模型、路由、供应商、请求日志、审计日志、用户、Playground 与 Simulator 的筛选区统一使用同一套分段、下拉、文本输入和平铺选项控件，筛选行为不变；模型、REST 服务与 MCP 的单价标签和价格预览改用币种符号加单位（如 `¥/1M`），不再显示 `CNY/1M` 这类币种代码，不影响计费。

  ### 升级说明

  - **数据库迁移**：必须应用 **0030**（`mcp_servers`、`mcp_server_items` 两张表，D1、Postgres、MySQL 脚本语义一致），详见 `docs/operators/migrations/0030-mcp-servers.md`。其余变更无需新增迁移或必填配置。
  - **发布顺序**：建议先备份数据库，使用 v2.15.0 migrate 镜像或对应脚本执行 0030，再滚动更新同版本 Proxy 与 Admin。新 Proxy 在表缺失时，`GET /v1/tools/pricing` 的 `mcp` 字段返回空数组；回退时可保留这两张表。
  - **兼容性**：`GET /v1/models?kind=audio` 保留为 `asr` 与 `tts` 的兼容别名；默认模型列表不包含向量模型；现有 Chat / Responses / Messages / Gemini 路由与鉴权方式不变。
  - **建议操作**：部署后在 MCP 服务页接入上游、同步目录并逐条启用，用「对外目录测试」验证 `/mcp`；抽查 `POST /v1/embeddings`、模型 / 供应商「检查官方更新」，并冒烟既有主要路由。

## 2.14.0

### Minor Changes

- [#209](https://github.com/OctaFuse/octafuse-gateway/pull/209) [`775cd46`](https://github.com/OctaFuse/octafuse-gateway/commit/775cd46283efb2788e399e45183d1856c60dc1f4) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.14.0 重点扩展图像与语音模型接入，并提升用户计费和后台配置体验。已有 OpenAI 客户端可以通过新适配器调用 MiniMax 图像与音频、火山方舟 / BytePlus Seedream 和 Gemini 图片模型，也可以按需使用厂商原生入口。管理员可以为同一用户、同一模型的不同路由组设置独立折扣，在用户详情中预览可用模型与折扣，并更安全地保存额度和网关配置。

  ### Proxy

  - **MiniMax 图像与音频接入**：新增 `minimax` 协议，通过 `minimax-asr-file`、`minimax-tts` 和 `minimax-image` 适配器，将 OpenAI 语音转写、语音合成和图像生成请求转换为 MiniMax 原生调用。同时提供 `POST /v1/minimax/speech_to_text`、`POST /v1/minimax/t2a_v2` 与 `POST /v1/minimax/image_generation` 原生入口；同步语音合成支持非流式及 SSE。转写按时长、语音合成按上游用量字符数、生图按成功张数计费，MiniMax 业务错误也会纳入网关的失败处理。
  - **Seedream 专用生图接入**：新增火山方舟与 BytePlus 共用的 `volcengine` 协议。OpenAI 图像生成请求可通过 `volcengine-image` 转换；原生入口 `POST /v1/volcengine/images/generations` 支持 JSON 和 SSE。两条入口均按成功张数计费，并将明确的宽高尺寸换算为分辨率计价档位；支持组图的模型可通过 OpenAI `n` 参数生成多张图片。
  - **Gemini 图片模型接入**：现有 Gemini `generateContent` / `streamGenerateContent` 入口补齐图片模型处理，也可通过新增的 `gemini-image` 适配器使用 OpenAI `POST /v1/images/generations`，对接 Gemini API 或 Vertex AI。图片与文本用量按响应分项计费；无有效图片、客户端取消或网关超时的 Gemini 生图请求不扣用户额度。OpenAI 入口返回 `b64_json` 图片与分项用量，支持参考图和尺寸映射。
  - **百炼原生能力扩展**：补齐 DashScope SpeechSynthesizer 语音合成及 SSE、多模态语音合成与生图的原生分流、异步文件转写提交与任务查询，并支持选择 Qwen-TTS-Realtime 会话透传。原有 OpenAI 转换路由保持可用；浏览器跨域调用放行 `language`、`X-DashScope-SSE` 与 `X-DashScope-Async` 请求头。
  - **更多厂商参数可由客户端传入**：OpenAI 图像生成、图像编辑、语音合成和转写入口支持将额外顶层字段按上游原生结构深度合并到请求体，便于传入图像比例、语音设置等厂商特有参数。OpenAI SDK 可通过 `extra_body` 发送这些字段；额外字段总量上限为 32KB，模型名及适配器声明的计费、响应解析关键字段仍受保护。
  - **用户折扣按路由组细分**：在现有用户级模型倍率基础上，新增按路由组设置不同倍率的能力。文本、图像和音频的实际扣费、`GET /v1/models` 及用户展示折扣采用一致的匹配规则：优先使用具体分组，随后使用 `*` 兜底；未匹配时保持原路由计费。已有“相乘”与“取较小值”组合模式继续生效。

  ### Admin

  - **用户详情重新分区**：按“概览”“额度与计费”“模型列表”“活动记录”组织信息，支持按模型和路由组编辑用户倍率。保存时只提交改动过的字段，避免用页面加载时的旧数据覆盖期间新增的消费；修改额度重置周期或时间不再清零本周期已消费额度，离开未保存页面时会提示。
  - **用户模型与折扣预览**：用户详情新增模型列表预览，按已保存的配置查看该用户可见的模型和分组折扣，便于核对目录倍率、路由倍率与最终倍率。预览默认展示 `default`、`free` 分组的文本模型，可按模型类型、分组或模型筛选；它不发起模型调用、不消耗用户 RPM，未保存的倍率不会进入预览。
  - **网关配置独立保存**：配置页每张卡片可分别保存，明确显示未保存状态，并支持撤销本卡片的修改，减少多个配置区一起提交造成的误操作。
  - **路由适配器更易选择和使用**：编辑路由时按供应商协议和模型名筛选适配器，并直接展示客户端入口、字段映射、计费方式、调用限制和 SDK 示例。供应商 DashScope 端点说明也更明确，帮助区分仅配置 Base 与按套餐配置部分端点的用法；已保存的路由不受影响。
  - **多模态调试完善**：调试台（Playground）和模拟器（Simulator）可调用 MiniMax、火山方舟及 DashScope 原生入口，并编辑 Gemini 生图请求、预览返回图片。MiniMax 非流式语音的 hex 音频可解码播放；生图样例按模型选择合适的最低分辨率档位，页面布局和请求编辑区域也同步优化。
  - **供应商卡片**：未配置密钥或待确认的卡片不再显示「点击前往」。导入供应商和编辑密钥时，仍可从弹窗打开对应平台。
  - **供应商预设扩展**：新增按量计费的“千问 AI 平台”，更新“千问 AI 平台（Token Plan）”主机与端点，并新增 MiniMax 国际站。按各渠道能力补齐百炼、千问、火山方舟、BytePlus、MiniMax，以及 DeepSeek、混元、千帆、智谱、LongCat、月之暗面、Kimi Code、阶跃、小米 MiMo 和七牛的 Responses 或 Anthropic 端点；LongCat 的 Chat 地址改为官方的 `/openai/v1/chat/completions`。硅基流动国内与国际站补齐生图、语音转写和语音合成地址，Together AI 补齐语音转写与语音合成，OpenRouter 补齐 Responses。百炼 Coding Plan、混元 Token Plan、百川和超算互联网没有对应官方入口，预设保持原样。原生图像和音频端点与 OpenAI 对话端点分开配置；只支持部分 OpenAI 能力的模板不再写 `openai.base`，改为列出确认过的完整地址，涉及智谱、Z.AI、硅基流动、Gemini 兼容层、xAI、Together、OpenRouter 和 Vercel AI Gateway。官方 OpenAI、Azure，以及该协议下能力都覆盖的 `base` 保持不变。已导入的供应商不会自动改写。
  - **新增模型预设**：新增 Claude Haiku 5.5（`claude-haiku-5-5`）、Gemini Nano Banana 2.1（`gemini-nano-banana-2.1`），以及 MiniMax 文件转写（`minimax-asr-1.0`）、语音合成（`minimax-speech-2.8-hd` / `minimax-speech-2.8-turbo`）和图像模型（`minimax-image-01` / `minimax-image-01-live`）。补齐对应模态、计费方式和目录价格，Claude Haiku 5.5 包含按提示长度区分的价格档位。
  - **目录价格与图像计价修正**：修正 Claude Sonnet 5.5 的缓存读取价格、Seedream 5.0 Pro 的分辨率价格档位，以及 Grok Imagine Image 2.0 的分辨率、质量和参考图计价。OpenAI 图像入口未传 `size` 时，可使用额外字段 `resolution` 选择计价档位；已有数据库模型不会自动改价。

  ### Core / 接口

  - **用户倍率数据结构扩展**：`users.charged_cost_factors` 保留原有“模型 → 数字”格式，新增“模型 → 分组倍率对象”格式，支持具体路由组和 `*` 兜底。新写入的计价审计通过 `user_charged_factor_route_group` 记录命中的分组键，数字配置或未命中时为 `null`。
  - **管理接口与参数审计**：新增只读接口 `GET /api/admin/users/:id/models`，供管理端预览指定用户的模型与折扣，按筛选条件限量返回。多模态请求日志补充 `extra_fields` 与 `restored_upstream_paths`，记录额外参数及网关恢复的受保护字段，data URL 内容会脱敏。

  ### 文档

  - **多模态配置与能力说明**：补充 MiniMax、Seedream、Gemini 图像接入和 OpenAI 图像兼容说明，更新百炼音频、用户分组倍率及相关 API 文档。新增厂商原生能力覆盖参考和图像模型文档生成工具，明确已支持入口、转换限制与尚未覆盖的能力。

  ### 升级说明

  - **数据库与部署**：从 v2.13.0 升级无需新增数据库结构迁移或必填配置。建议备份数据库后，将 Proxy、Admin 与 migrate 镜像统一更新到 v2.14.0；从更早版本升级时，仍需按顺序执行尚未应用的迁移。
  - **新能力按需配置**：MiniMax 图像与音频需为供应商补齐 `minimax.base`，Seedream 新适配器需补齐 `volcengine.base`，Gemini 图片转换需有效的 Gemini 端点，再导入所需模型并配置对应路由。已有 OpenAI 透传 Seedream 路由可以继续使用，无需强制切换；视频、音乐等未实现能力不因新增协议而自动可用。
  - **存量供应商与模型不自动更新**：导入预设不会覆盖数据库中已有的同 ID 模型或既有供应商端点。需要新主机、端点或修正价格时，请由管理员核对后手动调整。本次收窄的 OpenAI 端点同样不会改写已导入供应商；若卡片仍通过 Base 声明了未实际支持的端点，需要在供应商里改成具体地址。Anthropic 与 Google 的 CNY 预设为 USD × 7 的换算占位价，并非独立人民币刊例。若选择使用 `scripts/db/migrate-image-billing-modes.mjs` 更新图像数据，应先备份并检查 `--dry-run` 结果；脚本会修改多种指定目录模型的计费配置和价格，不仅是本次修正的型号，也不适用于 Sonnet 缓存价格更新，不应作为常规升级步骤直接执行 `--apply`。
  - **百炼图像尺寸参数变化**：`dashscope-image-qwen` 与 `dashscope-image-wan` 现在将 `size` 原样写入上游 `parameters.size`，不再自动把 `1024x1024` 改成 `1024*1024`。已有客户端或路由默认参数依赖这一转换时，需要调整；千问可按模型支持范围使用 `1K` / `2K` 或 `宽*高`，万相也应按对应模型要求填写，取值由上游校验。
  - **转换与流式边界**：`gemini-image` 只支持单张、非流式、`b64_json` 的图像生成，不支持 `/v1/images/edits`；需要流式或原始 Gemini 响应时使用原生入口。`volcengine-image` 同样只返回非流式 JSON，Seedream 5.0 Pro / Flash 的 `n` 只能为 1。MiniMax 文件转写转换不支持流式，单文件上限为 25MB；原生转写透传目前也会整段缓冲，不能实时下发 SSE，无法读取时长时按文件估算计费。
  - **用户倍率与接口兼容**：已有数字倍率配置及全局组合模式行为不变，无需重写存量配置。只有使用新分组配置时，直接读取或写入 `charged_cost_factors` 的业务系统才需兼容对象值；读取计价审计时应允许新增分组键。管理端模型预览是基于已保存配置的限量列表，不代表完整目录或未保存草稿的结果。
  - **额外参数使用范围**：额外字段必须按目标上游的原生结构传入，不能覆盖受保护字段。DashScope 语音合成的 `input.*` 参数仍需写在路由请求参数中；混合协议路由池会向每条候选路由发送同一份额外字段，应先确认它们适用于所有目标上游。
  - **建议核验**：升级后验证一条新多模态转换路由及一条原生路由，核对返回结果、成功图片数或语音用量与实际扣费；检查百炼图像尺寸、修正后的目录价格、用户分组倍率及兜底行为，并验证修改用户信息不会覆盖新增消费、网关配置卡片可独立保存。调试台直连上游仍可能产生供应商费用，完整网关鉴权与扣费应通过模拟器或真实客户端核验。

## 2.13.0

### Minor Changes

- [#202](https://github.com/OctaFuse/octafuse-gateway/pull/202) [`128ad2c`](https://github.com/OctaFuse/octafuse-gateway/commit/128ad2cd20389dfc436edcccf9756c1d52b019cb) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.13.0 重点升级供应商折扣计价、路由配置与调试，以及用量分析体验。管理员可以为供应商折扣设置有效期和分时倍率，在路由编辑器里直接测试尚未保存的配置，并更直观地查看费用、性能和可靠性。模型复制、业务时区统一和新增模型预设也让日常配置与运营更加方便。

  ### Proxy

  - **供应商折扣计价**：路由新增独立的供应商倍率，支持默认倍率、有效期和分时窗口，同时作用于用户计费和供应成本；标准价仍以模型目录价及官方时段倍率为准。供应商折扣未开始或已过期时，按倍率 `1` 计算，已保存的配置不会自动删除。文本、图像和音频模型使用一致的规则，智能体工具不参与此倍率计算。
  - **模型折扣展示同步**：模型目录及用户专属展示折扣纳入当前有效的供应商倍率，并返回其有效期和生效状态，方便业务系统展示与实际计费一致的折扣信息；实际调用仍遵循现有路由策略。
  - **历史客户端兼容**：为 SoloEnt Agent 历史版本补充 Anthropic 请求路径的临时兼容。正式调用入口仍为 `POST /v1/messages`，不新增通用客户端应使用的公开端点。

  ### Admin

  - **路由编辑器升级**：将路由映射、请求配置、计价配置和快速测试分区展示，减少复杂配置时的来回查找。新建路由不再列出已停用供应商；编辑或复制已有路由时，保留其绑定的停用供应商并明确标记。
  - **折扣配置与价格预览**：可分别设置供应商倍率、用户计费倍率和供应成本倍率；供应商基础折扣与分时折扣可设置各自的有效期。编辑时预览各时段的价格、最终倍率和毛利率，路由列表展示当前时段与折扣状态，多处计价说明补充计算依据，便于核对配置结果。
  - **未保存路由快速测试**：在路由编辑器内直接使用当前配置发起上游调用，无需先保存路由或离开弹窗。支持请求样例、请求体编辑、最终请求预览和响应查看；修改测试配置后会提示原结果已过期。测试不会保存草稿、扣减用户额度或写入请求日志，也不执行故障转移。
  - **调试页面更易使用**：Playground 与 Simulator 的文本模型调试统一请求编辑和响应展示方式，可选择样例、切换流式输出、编辑 JSON 并查看实际请求。响应区分别展示正文、思考内容、工具调用和原始数据，支持停止请求与局部滚动；工具调用展示仅用于检查响应，不会自动执行工具。
  - **模型复制**：可将当前模型配置复制为新模型，保留定价、模态、标签、说明、元数据和分时窗口。新模型 ID 默认追加 `-copy`，保存前可修改；复制不包含路由，需单独配置路由后才能对外使用。
  - **用量与可靠性分析升级**：模型、供应商和用户用量可切换概览、费用与用量、性能与质量视图，用户用量另可查看当前预算。汇总展示请求量、按请求加权的成功率、失败量、用户费用、供应成本和价差；支持搜索、供应商类型筛选及随筛选变化的汇总与 CSV 导出。查询失败时可重试，快速切换范围时不会被旧结果覆盖。
  - **统计口径与历史记录完善**：故障转移占比按至少发生一次转移的请求统计，流式速度只统计成功且时长有效的样本；近期错误及日志跳转使用当前选定区间。已删除供应商的历史用量保留日志中的名称，缺少名称时显示 ID 并标记已删除；无供应商归属的请求不混入供应商统计，没有输入 Token 时缓存命中率显示为 `—`。
  - **业务时区统一**：用量与可靠性页面的日历快捷范围、仪表盘趋势分桶和横轴按业务时区展示，默认“今天”在时区加载后重新计算。用户周期额度重置时间也按业务时区输入和回显；集成密钥最近使用时间、供应商额度检查时间与窗口重置时间采用相同显示口径。
  - **供应商卡片简化**：协议与能力标记更加紧凑，卡片保留必要的提示信息，移除与整卡点击重复的编辑入口。
  - **模型目录更新**：新增 GPT-6.1 Sol（`gpt-6.1-sol`）和 Claude Sonnet 5.5（`claude-sonnet-5-5`）预设，补齐对应的模型能力、USD / CNY 目录价格与导入校验。
  - **更多文本与多模态预设**：补充 Grok Build 0.1、Grok 4.20 Reasoning / Non-Reasoning、MiniMax M2.7 Highspeed、Kimi K2.7 Code Highspeed，以及 Qwen3.8 Max Prime、Qwen3.8 2.4T-A95B、Qwen3.8 27B 和 Qwen3.8 Omni Flash 预设，扩展可按需导入的模型目录。
  - **图像预设与目录价格修正**：新增 ByteDance Seedream 5.0 Flash（`doubao-seedream-5-0-flash`）和 Qwen Image 2.1 Pro（`qwen-image-2.1-pro`）预设；修正 Qwen Image 3.0 / Pro、Wan 2.7 Image / Pro 的 USD 预设价格，并为豆包 Seed 2.0 Mini / Lite / Pro 的 CNY 预设补齐 32K 及以内的输入定价档位。

  ### Core / 接口

  - **计价审计扩展**：新写入的模型请求计价审计使用 `pricing_audit.v = 6`，记录供应商倍率、实际命中的有效期与生效结果，便于还原当次用户费用和供应成本；历史日志不回写。
  - **分析接口扩展**：补充故障转移请求数与占比、成功流式样本的输出速度及用户成功请求数，供新版分析页面使用。原有 `failover_rate` 和 `tokens_per_second` 字段口径不变，用户预算信息仍表示账户当前状态，而非所选时间区间的历史余额。

  ### 文档

  - **配置与接口说明**：同步供应商倍率、有效期和分时计价规则，补充路由草稿测试、分析指标及业务时区的接口与使用说明。

  ### 升级说明

  - **数据库与部署**：从 v2.12.0 升级无需新增数据库迁移或必填配置。建议备份数据库后，将 Proxy、Admin 与 migrate 镜像统一更新到 v2.13.0；从更早版本升级时，仍需按顺序执行尚未应用的迁移。
  - **折扣启用**：未配置供应商倍率时默认按 `1` 计算。需要供应商折扣时，在路由计价配置中按需设置倍率、有效期和分时时段，并核对价格预览。该倍率同时影响用户计费与供应成本，不是仅用于记录供应商成本。
  - **字段语义变化**：v2.12.0 及更早版本中，`price_override.provider_factor` 只是 `metered_factor` 缺失时的回退值。2.13.0 起它是供应商倍率，会同时影响用户计费和供应成本。从 v1.7.0 及更早版本保存过、之后未再编辑的路由可能残留这个键；升级前请确认或删除，避免按新语义生效。
  - **调试边界**：快速测试直连所选上游，仍可能产生供应商调用费用；它不验证 Gateway 的用户鉴权、额度扣减和完整路由选择流程。完整调用链路应通过 Simulator 或真实客户端核验；实时 WebSocket 调试仍需使用已保存的路由。
  - **接口集成**：直接解析计价审计的业务系统应兼容 `v = 6` 及新增供应商倍率信息，同时保留历史版本解析。现有模型请求端点、鉴权方式和用户级倍率组合配置保持不变。
  - **模型导入**：新增预设需按需导入并配置路由。目录导入不会覆盖数据库中已有的同 ID 模型，自定义价格和配置保持不变。
  - **时区核对**：升级后检查 `BUSINESS_TIMEZONE`、分析页面“今天”的范围、仪表盘趋势和周期额度重置时间。使用夏令时时区时，D1 / MySQL 趋势分桶采用查询结束时刻的时区偏移，跨夏令时区间并非逐条转换；PostgreSQL 按时区规则转换。
  - **建议核验**：检查供应商折扣生效、未开始和到期三种状态的价格与计价审计；测试未保存路由及一条完整客户端调用；确认模型复制不携带原路由，并检查分析筛选、导出和已删除供应商的历史记录。

## 2.12.0

### Minor Changes

- [#186](https://github.com/OctaFuse/octafuse-gateway/pull/186) [`1c03b5f`](https://github.com/OctaFuse/octafuse-gateway/commit/1c03b5f0a33278d8e2021745c1713e8e297ed327) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.12.0 重点升级供应商账号管理、路由工作台和模型能力发现：管理员可以按稳定的供应商类型管理多个账号并直接查询支持渠道的余额或套餐额度，路由页面则补齐搜索、筛选、展示密度和粘性绑定用量；客户端也能从公开模型目录发现更多图像与音频请求入口。

  ### Proxy

  - **多模态请求入口发现**：`GET /v1/models` 与 `GET /catalog/models` 使用一致的 `inbound` 结构，按当前可见路由列出文本、图像生成、图像编辑、语音转写和语音合成入口。`kind=audio` 同时返回 ASR 与 TTS 模型，方便客户端按模型能力选择正确端点。
  - **模型列表不占用 RPM**：`GET /v1/models` 与 `GET /v1/me` 一样，不再计入用户和 API Key 的请求频率限制；即使周期额度或永久额度已经用尽，客户端仍可读取可用模型列表。
  - **模型定价信息直接可用**：`GET /v1/models` 的 `model_info.pricing_profile` 直接返回解析后的对象，非法数据返回 `null`；供应商字段为空时统一返回 `other`，减少不同模型目录接口之间的差异。
  - **流式空闲等待更宽松**：`STREAM_IDLE_TIMEOUT_MS` 默认值由 30 秒提高到 90 秒，降低推理模型在思考、工具调用或检索期间短暂停顿被误判为流式中断的概率；部署环境仍可覆盖该值。

  ### Admin

  - **供应商账号管理**：Providers 新增持久化的类型字段，账号名称只表示别名。管理员可以更清楚地区分同一平台的多个账号，并在路由、Playground、Simulator、请求日志和分析页面中统一看到“类型 + 别名”。编辑账号时默认隐藏当前 API Key，可按需查看或复制；未修改密钥时保存不会重新写入，新建账号的 ID 则由服务端生成。
  - **供应商额度查询**：对已配置密钥且类型受支持的账号，供应商卡片可实时查询余额或套餐周期额度。首批覆盖 DeepSeek、Moonshot、SiliconFlow、OpenRouter、Novita、DeepInfra、阶跃星辰、Vercel AI Gateway、OpenCode Go、MiniMax Token Plan、智谱 GLM Coding Plan 和 Z.AI GLM Coding Plan；结果不会保存到 Gateway 数据库。
  - **路由工作台升级**：Routes 支持按模型、上游模型和供应商搜索，增加供应商类型筛选以及精简、详细两种展示密度。路由卡片排序和供应商信息层级更稳定，选择会保存在当前浏览器。
  - **粘性绑定使用情况**：已启用粘性路由的路由组可直接查看各路由当前有效的绑定用户数和组内占比；停用路由仍保留未过期绑定时会显示提醒。绑定人数仅表示有效粘性关系，不代表实时并发或请求量。
  - **移动端与调试体验**：窄屏导航和复杂筛选改为抽屉式操作；Playground 与 Simulator 的流式响应只滚动结果区域，避免输出过程中整页跳动。供应商 Gemini 端点示例中的占位符也能按字面量正常显示。
  - **模型目录更新**：新增 MiMo V2.6 Pro、MiMo V2.6 Flash、MiMo V2.6 Pro Ultraspeed、GPT-6 Sol、GPT-6 Luna、Claude Opus 5.5 和 Grok 4.7 预设，并补齐对应的 USD / CNY 目录价格与导入校验。

  ### Core / 配置

  - **供应商类型数据模型**：迁移 `0029_provider_kind` 为供应商增加稳定的 `kind`，并将名称唯一约束调整为“账号别名 + 供应商类型”，为账号分类、筛选和额度查询提供统一依据。

  ### 文档

  - **使用与升级文档**：同步供应商管理、模型能力发现、流式超时和迁移 `0029` 的接口、配置及部署说明。

  ### 升级说明

  - **数据库迁移**：从 v2.11.0 升级前先备份数据库并执行迁移 `0029_provider_kind`，再滚动更新同版本 Proxy 与 Admin。D1 迁移会重建并复制相关表，迁移期间应避免写入；PostgreSQL 和 MySQL 会更新供应商表字段与唯一约束。
  - **存量供应商分类**：已有供应商迁移后保持未分类状态，现有账号和路由可以继续使用；建议管理员逐个编辑并选择正确类型。只有类型受支持且已配置有效 API Key 的账号才会显示可用的额度查询。
  - **模型列表兼容**：读取 `model_info.pricing_profile` 的客户端应兼容对象或 `null`；此前固定对该字段执行 `JSON.parse` 的客户端需要调整解析逻辑。OpenAI 标准模型列表字段和 Gateway 的请求鉴权方式不变。
  - **流式超时行为**：未显式配置 `STREAM_IDLE_TIMEOUT_MS` 的部署升级后会采用 90 秒默认值。已有环境变量继续生效，无需修改；对更短故障检测时间有明确要求时可自行覆盖。
  - **目录导入行为**：模型目录导入不会覆盖数据库中已有的同 ID 模型。新增模型需要按需导入并配置路由，已有自定义模型和价格保持不变。
  - **建议核验**：升级后检查供应商类型与同名账号、至少一个受支持渠道的额度查询、路由搜索与粘性绑定人数、多模态模型入口、模型列表 RPM 豁免，以及长流式请求的空闲等待行为。

## 2.11.0

### Minor Changes

- [#172](https://github.com/OctaFuse/octafuse-gateway/pull/172) [`2e4325b`](https://github.com/OctaFuse/octafuse-gateway/commit/2e4325b50e2cdc63ad77b14d7dd660f789a3c6d3) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.11.0 重点提升文本流式请求的稳定性与故障转移能力，并扩展用户级模型计价策略：运维可以控制用户倍率与路由倍率的组合方式，业务系统可以直接获取指定用户的模型展示折扣；同时统一无可用路由等代理错误的对接契约，并补充最新模型与价格目录。

  ### Proxy

  - **文本流式超时保护**：Chat Completions、Responses、Anthropic Messages 与 Gemini 流式请求新增首包、流中空闲和记账绝对兜底三档保护。默认分别为 2 分钟、30 秒和 10 分钟，也可通过 `STREAM_FIRST_CHUNK_TIMEOUT_MS`、`STREAM_IDLE_TIMEOUT_MS`、`USAGE_SAFETY_TIMEOUT_MS` 按部署环境调整；流中空闲超时会取消上游并将请求记录为 `incomplete`，避免连接长期悬挂。
  - **首个流式事件故障转移**：可通过 `STREAM_FIRST_EVENT_TIMEOUT_MS` 与 `STREAM_FIRST_EVENT_TIMEOUT_ROUTE_GROUPS` 为指定路由组启用首个 SSE 事件超时。命中超时后，本次上游尝试按 524 失败处理并继续故障转移；该能力默认关闭，未指定路由组时仅作用于 `default`。
  - **统一代理错误契约**：面向客户端的错误响应统一使用 `X-OctaFuse-Error-Code` 分类，并补充完整错误码说明。模型存在但当前入口没有可用上游目标时，统一返回 `404 gateway.no_route` 与 `No available route`，便于客户端区分模型不存在、路由缺失和上游失败。
  - **用户计费倍率策略**：用户模型倍率支持 `multiply` 与 `min` 两种全局组合模式。默认 `multiply` 延续“路由用户计费倍率 × 用户倍率”；`min` 则取路由倍率与用户倍率中的较小值。LLM、Images 与 Audio 的实际扣费、模型价格展示和计价审计使用同一模式。

  ### Admin

  - **用户倍率模式配置**：Gateway 配置页新增用户计费倍率组合方式，可直接选择默认的叠乘模式或最低倍率模式；配置通过 `USER_CHARGED_COST_FACTOR_MODE` 保存，Proxy 约 30 秒内刷新。
  - **用户专属展示折扣接口**：新增 `GET /admin/users/:id/display-discounts`，供门户或业务服务在公开模型目录上叠加指定用户的模型折扣。接口需要管理端 `users.read` 权限，只返回该用户已配置倍率且存在可用路由的模型，不占用用户或 API Key 的 RPM。
  - **模型与价格目录更新**：新增 GPT Image 2.5 Flare、GPT Image 2.5 Sunburst 与 GLM-5.3-FlashX 预设；同步调整 Claude Sonnet 5、GPT-5.6 Terra 和 GPT-5.6 Luna 的 USD / CNY 目录价格，并补齐对应的导入校验。

  ### Core / 配置

  - **倍率审计信息完善**：模型请求的 `pricing_audit` 可记录用户倍率组合模式和最终组合倍率，便于核对路由价格、用户折扣与实际扣费之间的关系；未给用户配置当前模型倍率时，仍保持原路由价格。
  - **跨部署配置一致**：流式超时环境变量已接入 Node / Docker 与 Cloudflare 配置生成流程；无效或非正整数值会回退到代码默认值。首个 SSE 事件故障转移和用户倍率模式保存在 `system_config`，无需新增数据库字段。

  ### 文档

  - **错误与流式运行说明**：新增代理错误码参考，并补充流式超时、故障转移、请求日志状态和不同部署方式下的配置位置。
  - **用户计价与目录接入**：补充两种用户倍率组合方式、个性化折扣 overlay 接口，以及新增图片和文本模型的目录与计价说明。

  ### 升级说明

  - **数据库迁移**：本版本没有新增数据库迁移，可在已完成 v2.10.0 数据库迁移的环境中直接升级 Proxy 与 Admin。
  - **错误状态兼容**：`gateway.no_route` 从 `502` 调整为 `404`，响应文案统一为 `No available route`。如果客户端、监控或重试规则依赖原状态码或旧文案，请改为优先判断 `X-OctaFuse-Error-Code: gateway.no_route`。
  - **流式超时行为**：三档流式保护升级后即按默认值生效。存在超长静默思考、工具调用或检索任务时，请在部署前评估并按需提高环境变量；`STREAM_FIRST_EVENT_TIMEOUT_MS` 默认关闭，不会在未配置时改变首事件故障转移行为。
  - **用户倍率兼容**：默认 `multiply` 与 v2.10.0 及更早版本的用户倍率算法一致。只有明确切换为 `min` 后，已配置用户倍率的 LLM、Images 与 Audio 计费和展示价格才会采用最低倍率策略。
  - **目录导入行为**：模型目录导入不会覆盖数据库中已存在的同 ID 模型。已有 Claude Sonnet 5、GPT-5.6 Terra 或 GPT-5.6 Luna 如需采用新目录价格，请由管理员核对后手动更新；新增模型也需要按需导入并配置路由。
  - **建议核验**：升级后分别验证长流式请求、空闲超时与可选首事件故障转移；检查无可用路由响应的状态码和错误头；再核对两种用户倍率模式、个性化折扣接口权限及新增模型的目录价格。

## 2.10.0

### Minor Changes

- [#165](https://github.com/OctaFuse/octafuse-gateway/pull/165) [`891b55a`](https://github.com/OctaFuse/octafuse-gateway/commit/891b55aa41423de3e3ab876799573035244eff6b) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.10.0 重点增强路由参数控制、模型能力发现和额度审计：管理员可以分别控制请求体与转发请求头的覆盖优先级，客户端可从模型列表识别支持的请求入口，管理后台则补齐永久额度变更记录、组合筛选和新模型目录。

  ### Proxy

  - **路由参数强制覆盖**：路由自定义参数支持分别开启请求体和请求头的强制覆盖。默认仍由客户端显式值优先；开启后，路由配置可覆盖客户端同名值，可用于固定 `max_tokens`、渠道参数或指定的上游请求头。
  - **模型请求入口发现**：`GET /v1/models` 的 `model_info` 新增 `inbound`，以 `protocol` 与 `operation` 列出当前可用的 Chat Completions、Responses、Anthropic Messages 或 Gemini generateContent 请求入口，方便客户端选择正确调用方式。
  - **Responses 流式兼容**：当 OpenAI Responses 上游流式事件缺少顶层 `sequence_number` 时，网关会按连接补充递增序号；上游已有序号保持不变，避免严格校验该字段的客户端中断。

  ### Admin

  - **额度审计增强**：管理员直接修改永久额度时使用独立的 `admin_patch_wallet` 原因码，并记录周期额度、永久额度及当前余额的调整前后快照，便于核对额度变化。
  - **审计日志筛选**：事件类型、来源、操作者等条件支持多选；默认事件范围会准确传递给查询接口，不再混入默认排除的用量扣费事件。
  - **用户详情整合**：永久额度的发放与修改记录统一展示在用户审计日志中，并复用一致的变更详情组件，减少额度记录分散在多个区域的情况。
  - **模型目录更新**：新增 Claude Fable 5.1、GPT-6 Astra 和 DeepSeek V4.1 Flash 预设；同时按最新目录价格调整 DeepSeek V4 Flash 的输入、输出与缓存读取价格，并保留工作日峰谷时段配置。

  ### Core / 配置

  - **自定义参数结构统一**：路由 `custom_params` 规范为 `{ headers, body, force_override }` 信封结构。历史扁平 JSON 仍可读取，管理后台再次保存时会自动规范为新结构。
  - **覆盖边界保持安全**：鉴权、`Content-Type` 和 hop-by-hop 等受保护请求头仍不能由路由或客户端覆盖；请求体与请求头的强制覆盖开关彼此独立。

  ### 文档

  - **接口与配置说明**：补充模型请求入口、路由默认参数合并、强制覆盖、Responses 流式序号兜底和额度审计原因码说明。

  ### 升级说明

  - **数据库迁移**：本版本没有新增数据库迁移，可直接在已完成 v2.9.0 迁移的数据库上升级 Proxy 与 Admin。
  - **自定义参数兼容**：历史扁平 `custom_params` 可以继续运行；升级后建议在管理后台检查关键路由并保存为新结构。请求体仍默认由客户端同名字段优先。
  - **请求头优先级**：v2.10.0 默认允许客户端同名请求头优先于路由配置。若某个自定义上游请求头必须由运维固定，请为该路由设置 `force_override.headers: true`。
  - **目录导入行为**：模型目录导入不会覆盖数据库中已存在的同 ID 模型。已有 `deepseek-v4-flash` 如需采用新目录价格，应由管理员核对后手动更新；新模型预设也需要按需导入。
  - **建议核验**：升级后验证关键路由的请求体与请求头优先级、`GET /v1/models` 的 `model_info.inbound`、Responses 流式调用、永久额度审计记录和审计日志默认筛选。

## 2.9.0

### Minor Changes

- [#156](https://github.com/OctaFuse/octafuse-gateway/pull/156) [`f4544a2`](https://github.com/OctaFuse/octafuse-gateway/commit/f4544a22bb647826ca4e92fb58d27a361ae898a2) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.9.0 重点完善流量治理、用量观测和管理体验：管理员可以分别限制用户与单把 API Key 的请求频率，通过密钥分析和入口域名记录定位流量来源；管理后台总览、路由调试与 Cloudflare 多域名部署也同步升级。

  ### Proxy

  - **用户与 API Key 双层限流**：用户级 RPM 控制该用户所有 Key 的合计请求量，Key 级 RPM 控制单把密钥。两层独立执行，并按当前时刻向前回溯 60 秒，不会在 UTC 自然分钟切换时重置。
  - **清晰的超限反馈**：超过任一层上限时返回 `429 gateway.rate_limited`，并通过 `Retry-After` 告知再次尝试前的等待时间；`GET /v1/me` 不参与两层计数。
  - **入口与密钥观测**：请求日志新增 `ingress_host`，用于记录请求实际进入的 Host，但不参与访问控制；写入请求用量时同步更新 API Key 的 `last_used_at`。
  - **路由自定义请求头**：`custom_params.headers` 作为上游 HTTP Headers 发送，不再混入 JSON 请求体；鉴权、Host、Content-Length 等受保护请求头不会被自定义值覆盖。
  - **默认参数合并**：除 `headers` 外的 `custom_params` 继续作为请求体默认值，并与客户端 JSON 深度合并；客户端显式值优先，因此该配置不能作为强制参数上限。
  - **计费记录一致性**：Chat、Responses、Anthropic Messages 和 Gemini 共用结构化的计费记录流程，统一整理用量、错误和上游请求 ID 后再写入日志；现有计费口径保持不变。
  - **Images Edits 兼容**：单张参考图使用 `image`，多张参考图使用 `image[]`，提升不同 OpenAI 兼容上游的接收兼容性。

  ### Admin

  - **限流配置**：用户详情可设置用户合计 RPM，用户列表会同步展示该限制，Keys 页面可设置单 Key RPM；空值表示不限，`0` 表示拒绝所有计次请求，小数和负数会被界面与 Admin API 一致拒绝。
  - **运营总览**：Dashboard 集中展示请求量、成功率、平均延迟、用户费用、趋势、热门模型、活跃用户、近期请求和错误信息。
  - **密钥分析**：新增按 API Key 汇总的请求量、Token、费用和最近使用时间；用户请求日志支持按 `api_key_id` 筛选，便于定位具体客户端或应用。
  - **分析页面对比**：模型、供应商和用户用量页面支持同时展开多条明细，减少逐项对比时反复开合。
  - **路由调试**：路由编辑将上游请求头与 JSON 默认参数分开配置；Playground 可预览最终发送的请求头和上游请求体，鉴权类敏感请求头会自动脱敏。
  - **供应商与模型目录**：新增 SiliconFlow 国际站导入模板并区分国内、国际端点，在供应商导入和配置界面补充平台或密钥页面快捷入口；新增 Gemini 3.8 Flash 模型预设，为 DeepSeek V4 Pro / Flash 的内置预设补齐工作日官方高峰时段，并修正 23 个阿里云百炼模型的 USD / CNY 预设价格。
  - **自托管管理后台修复**：修复 Node / Docker 管理后台经反向代理访问时，创建或修改集成密钥可能被同源校验误判为 `403` 的问题；非同源写操作仍会被拒绝。
  - **交互一致性**：多处保存、删除和异常反馈统一使用页面通知与确认对话框。

  ### Core / 部署

  - **迁移 0028**：`users.rate_limit` 保存用户共享限流，`api_keys.rate_limit` 保存单 Key 限流；`api_key_request_logs.ingress_host` 保存入口 Host，并增加 `ingress_host + created_at` 查询索引。D1、Postgres、MySQL 语义一致。
  - **滚动窗口实现**：Key 与用户窗口分别维护过去 60 秒的请求时间，跨 UTC 自然分钟不会重置；实际超限层决定本次 `Retry-After`。
  - **Cloudflare 多域名**：`PROXY_CUSTOM_DOMAIN` 与 `ADMIN_CUSTOM_DOMAIN` 支持以逗号分隔多个自定义域名；空白项会被忽略，重复域名会去重，单域名配置继续兼容。
  - **计价展示修正**：同优先级、同权重路由在展示代表价格时优先采用当前综合倍率更低的路由，使目录折扣更贴近可用价格；实际请求仍遵循原有选路策略。

  ### 文档

  - **限流与观测**：补充用户 / Key 双层 RPM、滚动窗口、`Retry-After`、`GET /v1/me` 豁免、单实例软上限与入口 Host 的接口和数据模型说明。
  - **路由请求配置**：明确自定义 Headers、请求体默认参数、客户端值优先规则和受保护请求头边界。
  - **Cloudflare 部署**：补充多域名环境变量格式、生成配置和部署行为。

  ### 升级说明

  - **数据库迁移**：必须应用 **0028**；新列均可空，未配置 `rate_limit` 的存量用户与 API Key 保持不限流。
  - **发布顺序**：备份数据库后先运行 v2.9.0 migrate，再滚动更新同版本 Proxy 与 Admin。回退旧版本时可保留新增列，无需立即删除。
  - **限流边界**：RPM 计数默认保存在每个 Proxy 进程 / isolate 内存中；Node 单进程接近精确，多进程、多副本或 Cloudflare 多 isolate 场景属于软上限，重启会重置窗口状态。
  - **配置兼容**：现有客户端 API 路径和鉴权方式保持不变，旧的单域名环境变量继续有效。用户级与 Key 级 RPM 不要求互相复制或满足大小关系。
  - **路由参数**：`custom_params.headers` 仅用于上游请求头；其余 `custom_params` 是默认请求体参数。客户端显式参数优先，不能仅凭此配置实现强制封顶。
  - **建议核验**：验证用户与 Key 两层 RPM、429 `Retry-After`、`GET /v1/me` 豁免、API Key 最近使用时间与分析数据、入口 Host 日志、自定义请求头，以及既有 Chat / Responses / Messages / Gemini / Images / Audio 路由。

## 2.8.0

### Minor Changes

- [#137](https://github.com/OctaFuse/octafuse-gateway/pull/137) [`654d29a`](https://github.com/OctaFuse/octafuse-gateway/commit/654d29a3f4d43cd0d8911ec43572540e0296e774) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.8.0 重点升级额度、协议转换和峰谷计价：周期额度与永久额度分开记账，可同时承载订阅与加购；协议适配统一由注册表描述；模型官方时段与路由倍率可组合计算，并通过模型列表接口向前台输出当前折扣。同时，本版本打通阿里云百炼千问 / 万相的 OpenAI Images 调用路径，并补齐 Node / Docker 环境的实时语音调试能力。

  ### Proxy

  - **永久额度扣费**：先扣周期额度，不够的差额扣永久额度；`budget_max` 非空时总剩余 = 周期剩余 + wallet 余额，总剩余 ≤ 0 才 403。周期上限为 0 但 wallet 仍有余额时可继续请求。请求日志增加 `charged_wallet_cost`。
  - **DashScope 生图转换**：客户端仍打 `POST /v1/images/generations`；适配器 `dashscope-image-qwen` / `dashscope-image-wan` 改写为 DashScope `images.generations.multimodal`。千问 / 万相按张计费；千问 Pro 从响应 usage 反推 1K/2K 档。默认返回 URL，`response_format=b64_json` 时下载 OSS 再转 base64。
  - **额度预检**：Images / Audio / Tools 预检与实扣使用同一套周期 + 永久总余额，不再把 `budget_max=0` 误判为超额。
  - **模型列表价格信息**：`GET /v1/models` 与公开的 `GET /catalog/models` 按路由组返回 `discounts`，包含当前综合倍率、完整时段、业务时区和代表路由信息；`Discount.<group>:<factor>` 标签改为按当刻结果自动派生。
  - **峰谷计价合成**：目录标准价先乘模型 `pricing_profile.schedule` 的官方时段倍率，再分别乘路由的用户计费 / 供应成本倍率。模型存在官方时段时，路由须沿用相同的时段形状，只配置本路由倍率，避免上下游峰谷窗口错位。

  ### Admin

  - **永久额度加额**：新增 `POST /api/admin/users/:id/wallet/credit`（`kind` + `external_ref` 幂等）。用户详情拆开展示周期额度与永久额度；加购不要再写入 `budget_max`。`PATCH` 仍可修正 wallet 绝对值。
  - **DashScope 生图联调**：Playground / Simulator 对千问 / 万相转换路由使用 OpenAI Images JSON；调试台改写成 multimodal，模拟器走 Proxy `/v1/images/generations`。
  - **路由适配器**：下拉项从统一注册表生成，直接标明客户端协议 / 端点到上游协议 / 端点的映射；选中后自动回填匹配字段，避免透传与转换混淆。
  - **实时语音**：DashScope realtime ASR 默认改用浏览器麦克风；Docker Admin 运行层带上 `ws`，Node 入口为 `node-server.mjs`，调试台实时 ASR 不再 501。
  - **模型预设**：新增 `hy4-preview`、`qwen3.8-flash`、`glm-5.3-flash`。目录导入不再写入 `model_tags`，标签由运营导入后自行维护。
  - **模型 / 路由编辑**：模型页可维护官方时段倍率；路由页继承模型时段形状，并分别配置用户计费与供应成本倍率，同时预览每个时段的实际价格。

  ### Core

  - **统一协议适配注册表**：适配器 ID、客户端入口、上游协议 / 端点、模态、交互形态与计费口径集中到 `ADAPTER_REGISTRY`；配置层适配器与运行时 driver 分离，一个 driver 可服务多个稳定适配器 ID，便于后续扩展新模型协议。
  - **定价与展示口径统一**：目录标准价、模型官方时段和路由时段使用同一套解析与命中逻辑；模型列表的 `discounts` 与真实计费共用倍率语义，但仅用于展示，不参与替代账单计算。
  - **迁移 0027**：`users` 增加 `wallet_granted` / `wallet_spent`；`user_audit_logs.dedup_key` 唯一约束；`api_key_request_logs.charged_wallet_cost`。回填把 `budget_max − max(spent, base)` 的剩余迁入 wallet；`budget_max IS NULL` 与到期清零行（`max=0 AND period=none`）不抬回 `budget_base`；超支欠账钳到 0。

  ### 文档

  - **永久额度**：用户接口、Admin API、数据模型与请求生命周期写明先周期后永久、加额幂等与 0027 回填。
  - **协议与计价**：新增适配器 / driver 架构说明，补齐模型官方时段、路由倍率以及 `/v1/models` / `/catalog/models` 的 `discounts` 字段语义。
  - **DashScope 生图**：新增架构文档，标明 OpenAI Images 入口、转换适配器、按张计费与验收路径。
  - **Docker Admin**：standalone 入口、`ws` 拷贝与实时 WebSocket 约束写入部署与构建说明。

  ### 升级说明

  - **数据库迁移**：必须应用 **0027**；D1、Postgres 与 MySQL 语义一致。上线前分别使用 `0027-user-wallet-credit-audit.d1.sql`（D1）或 `0027-user-wallet-credit-audit.sql`（Postgres / MySQL）只读核对。
  - **发布顺序**：v2.8.0 的 Proxy / Admin 会直接读取 0027 新列，不能先连接未迁移的数据库。请在维护窗口内备份并暂停请求及 Admin 写入，执行 0027 后立即部署同版本 Proxy / Admin；禁止新旧版本混跑。确认服务正常后，门户再切到 `POST /api/admin/users/:id/wallet/credit`，不要再通过累加 `budget_max` 发放购买额度。
  - **配置变更**：阿里云千问 / 万相生图需路由适配器选 `dashscope-image-qwen` 或 `dashscope-image-wan`，请求协议保持 `openai` / `images.generations`。Token Plan 须显式覆盖 `images.generations.multimodal`。模型配置了官方时段后，既有路由时段必须调整为相同的窗口与星期形状。
  - **接口影响**：`GET /v1/models` 与 `GET /catalog/models` 增加 `discounts`，现有字段保持兼容。Chat / Messages / Gemini / Audio / Responses 入口不变。
  - **兼容性影响**：额度判定改为周期额度与永久额度的总余额；周期用尽但 wallet 有余额的用户将从 403 变为可继续调用。已导入模型行不会被静态目录覆盖。
  - **建议操作**：部署后核验 0027 回填、wallet 加额幂等与请求日志 `charged_wallet_cost`；检查模型 / 路由时段的实际价格预览和模型列表 `discounts`；再用 Playground / Simulator 冒烟 DashScope 生图、实时 ASR（麦克风）及既有 chat / messages / gemini / images / audio。

## 2.7.0

### Minor Changes

- [#124](https://github.com/OctaFuse/octafuse-gateway/pull/124) [`7a7adfe`](https://github.com/OctaFuse/octafuse-gateway/commit/7a7adfe7cc76ec60d392b41efbda3145a07e9f86) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.7.0 为用户增加按模型维护的计费倍率，新增 DashScope 同步多模态 ASR 入口，并让每日时段可按工作日 / 周末分别定价；管理后台同步整理用户、请求日志与供应商目录。

  ### Proxy

  - **用户计费倍率**：LLM / Images / Audio 在路由 Charged cost 之后再乘 `users.charged_cost_factors[models.id]`；只改最终 `charged_cost` 与预算累加，供应成本与目录标准价不变。智能体工具不应用。Images / Audio 预检与实扣使用同一最终金额。`pricing_audit` v4 可带 `user_charged_factor`（未命中为 `null`）。
  - **DashScope 同步 ASR**：新增 `POST /v1/dashscope/services/aigc/multimodal-generation/generation`，按 `dashscope` + `audio.transcriptions.multimodal` 透传上游原生 JSON，并以 `usage.duration` / `usage.seconds` 按秒计费。
  - **分时计价按星期**：时段窗口可写可选 `days`（ISO 1=周一 … 7=周日），未写则每天循环；跨午夜时 `days` 锚定窗口开始日。工作日 / 周末可配置不同倍率。

  ### Admin

  - **Charged cost factors**：`POST` / `PATCH /api/admin/users` 可写入 `{ "<models.id>": number }`；未知模型 ID、负数拒绝。用户详情页按模型 ID 增删行，随计划一并保存；仅改该字段时审计 `reason_code` 为 `admin_patch_charged_cost_factors`。
  - **用户列表**：额度改为已消费 / 上限进度条，并展示周期重置、Keys 激活数 / 总数与用户计费倍率摘要；筛选与排序扫描效率同步整理。
  - **请求日志**：入站 / 上游协议路径、供应商与路由组并列展示，并按模型类型与操作打功能标签。
  - **调试台 / 模拟器**：请求体预览更完整；补齐 DashScope 同步 ASR 与 realtime 操作模板校验。
  - **供应商导入**：新增超算互联网 SCNet 模板（OpenAI chat + Anthropic Messages）。
  - **模型预设**：阿里云百炼目录收录 `qwen-image-3.0` / `qwen-image-3.0-pro` / `wan2.7-image` / `wan2.7-image-pro`（按张计费）。上游仍是 DashScope 原生接口，导入后不能直接打 `/v1/images/generations`。
  - **路由编辑**：每日时段编辑支持按星期选择，并展示工作日 / 周末提示。

  ### Core

  - **迁移 0026**：`users` 增加 `charged_cost_factors`（D1 / Postgres / MySQL）。鉴权 JOIN 带上该列，请求路径不再额外查用户。
  - **分时计价**：`pricing-schedule` 解析、校验与命中逻辑支持可选 `days`，并写入 `pricing_audit.schedule.local_weekday`。

  ### 文档

  - **用户计费倍率**：用户接口、Admin API 与流式计费说明补齐倍率相乘、预检与 `pricing_audit` v4。
  - **DashScope 音频**：同步多模态 ASR 入口、adapter 与 Playground / Simulator 联调路径写入架构与用户接口。
  - **分时计价**：时段 `days` 与业务时区下的星期命中规则写入时间与计费文档。
  - **文生图目录**：收录阿里云百炼当前代图片模型，并标明尚未接入 OpenAI Images 驱动。

  ### 升级说明

  - **数据库迁移**：必须应用 **0026**；三种数据库语义一致。未配置 `charged_cost_factors` 的用户计费行为与升级前一致。
  - **发布顺序**：拉取同版本的 proxy、admin 和 migrate 镜像；按现有发布流程执行一次 migrate Job，然后滚动重启 proxy 和 admin。
  - **配置变更**：需要按用户打折或加价时，在管理后台用户详情或 Admin API 写入对应目录模型 ID 的倍率。分时窗口若要区分工作日 / 周末，为窗口补 `days`；省略则仍每天生效。
  - **兼容性影响**：现有 Chat、Messages、Gemini、Images、Audio 和 Responses 接口保持不变。DashScope 同步 ASR 为增量入口。未写 `days` 的旧时段配置继续每天循环。阿里云图片预设仅进目录，不会自动打通 `/v1/images/generations`。
  - **建议操作**：部署后核验迁移 0026、用户计费倍率保存与请求日志中的 `user_charged_factor`；用 Playground / Simulator 冒烟 DashScope 同步 ASR 与既有 chat / messages / gemini / images / audio；如需新图片目录，再导入阿里云预设，但不要期待 OpenAI Images 入口可用。

## 2.6.0

### Minor Changes

- [#118](https://github.com/OctaFuse/octafuse-gateway/pull/118) [`9cf11c9`](https://github.com/OctaFuse/octafuse-gateway/commit/9cf11c904333aa35377d312fabd229350c71a95f) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.6.0 重点完善项目级 Vertex AI 的服务账号鉴权与文生图计费，优化 Admin 路由、Playground 和 Simulator 的使用体验，同时新增多项供应商导入模板，并更新 Gemini 3.1 Flash-Lite 的模型 ID。

  ### Proxy

  - **项目级 Vertex AI 鉴权**：在供应商凭证栏粘贴 GCP 服务账号 JSON，Gateway 会在请求发出前自动换取 OAuth 2.0 access token。Vertex AI 的 OpenAI 兼容端点（`.../endpoints/openapi`）与原生 Gemini 端点均通过 `Authorization: Bearer` 鉴权，不会将服务账号 JSON 拼接到 `?key=` 或原样发送给上游。
  - **OpenAI 模型前缀**：通过 Vertex AI 的 OpenAI 兼容端点调用时，如果 `provider_model_name` 缺少 `google/`，Gateway 会自动补齐；原生 Gemini 端点保持原模型名。
  - **文生图计费**：通过 `image_billing_mode` 明确区分按 Token（`token`）和按张（`per_image`）计费；客户端取消、Gateway 超时以及明确的上游错误均不扣费。仅包含旧版 `image` 块但未声明计费模式的配置不再计费。
  - **每日时段计费**：新增 `schedule.mode: "override"`。命中每日时段后直接使用该时段的倍率，未命中时使用默认倍率；未设置 `mode` 的旧配置继续采用倍率叠乘规则。

  ### Admin

  - **Vertex AI 导入模板**：新增项目级 Vertex AI 模板；导入后替换项目 ID，并在供应商凭证栏粘贴 GCP 服务账号 JSON。Playground 使用与 Proxy 相同的凭证解析和 access token 换取流程。
  - **Gemini 鉴权**：供应商的 Gemini 端点可选择 `query-key` 或 `bearer`；使用服务账号时自动强制采用 Bearer 鉴权。
  - **路由编辑**：优化每日时段和计费倍率的展示与编辑，明确区分默认倍率与时段覆盖倍率，并改进倍率格式和时段提示。
  - **Playground / Simulator**：Playground 增加更多 LLM 请求样例、流式响应观察和 Gemini 工具调用联调能力；Simulator 可按客户端请求入口选择协议。
  - **供应商导入模板**：新增 BytePlus、阿里云百炼国际站、Meta Model API、Cerebras、SambaNova、DeepInfra、Novita、Command Code、Hugging Face 和 Vercel 等模板，并补充相应图标与端点配置。
  - **目录与导航**：优化模型目录、侧栏导航，以及供应商图标和端点信息的展示。
  - **模型预设**：将 `gemini-3.1-flash-lite-preview` 调整为 Google 当前使用的模型 ID `gemini-3.1-flash-lite`。该模型目前仍处于预览阶段，已导入的旧模型记录不会被静态目录自动更新。

  ### Core

  - **GCP JWT**：改进服务账号私钥的 PEM 解码和 JWT 签名，提升其在 Workers 与 Node.js 环境中的兼容性和稳定性。

  ### 文档

  - **项目级 Vertex AI**：更新用户 API 和供应商导入文档，明确服务账号 JSON、OAuth access token 与 Bearer 鉴权流程；删除已废弃的双协议说明。
  - **文生图**：补充两种计费模式、取消或超时不扣费，以及旧版配置的兼容规则。
  - **界面与部署**：更新 README 截图、路由与协议配置说明，以及容器镜像发布文档。

  ### 升级说明

  - **数据库迁移**：本版本没有数据库表结构变更。对于使用内置图片模型旧价目的 Postgres 部署，可先运行 `node scripts/db/migrate-image-billing-modes.mjs --dry-run`，确认后再运行 `--apply`。该脚本只处理已知的内置模型 ID；MySQL、D1 及自定义模型需要人工核对并补充 `image_billing_mode`。
  - **发布顺序**：拉取同版本的 proxy、admin 和 migrate 镜像；按现有发布流程执行一次 migrate Job，然后滚动重启 proxy 和 admin。
  - **配置变更**：项目级 Vertex AI 请在供应商凭证栏粘贴 GCP 服务账号 JSON，并替换导入模板中的 `YOUR_PROJECT_ID`；不要将 Vertex API Key 或服务账号 JSON 写入 `?key=`。
  - **兼容性影响**：现有 Chat、Messages、Gemini、Images、Audio 和 Responses 接口保持不变。已导入的 `gemini-3.1-flash-lite-preview` 不会自动改名，可删除后重新导入或通过 PATCH 修改。仅包含旧版 `image` 块但未声明 `image_billing_mode` 的图片价目将不再扣费；包含有效 `image_*` Token 单价的旧配置仍按 Token 模式计费。
  - **建议操作**：在 Admin 中核验 Vertex AI 服务账号的导入和鉴权，并通过 Playground 与 Simulator 验证请求；检查所有文生图模型的 `token` / `per_image` 配置，以及取消或超时不扣费的行为；如需使用新的 Flash-Lite 模型 ID，再导入 `gemini-3.1-flash-lite`。

## 2.5.0

### Minor Changes

- [#102](https://github.com/OctaFuse/octafuse-gateway/pull/102) [`e659ee5`](https://github.com/OctaFuse/octafuse-gateway/commit/e659ee5b23006804a8f32f59016f1171e7590848) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.5.0 新增 OpenAI Responses 兼容入口，并重构 Admin Routes 工作台（总览 / 按模型、未接线模型）；同步扩充 Gemini 3.7 Flash、GLM-5.3、Grok 4.6 等模型目录。

  ### Proxy

  - **OpenAI Responses**：新增 `POST /v1/responses`，按 Chat 同一套鉴权、预算、Surface 选路、failover 与异步记账透传上游；支持非流式 JSON 与 `stream=true` typed SSE。
  - **Responses 会话约束**：`previous_response_id` 仅在单一上游目标（或不会切换目标的路由池）下透传；多目标无法保证回到同一上游时返回 **409** `responses.state_route_unavailable`。当前不提供 Conversations、background retrieve/cancel 或 Chat ↔ Responses 转换。
  - **流式计费**：Responses usage 取自终态事件（`response.completed` / `response.incomplete`），计入 reasoning / cached tokens。

  ### Admin

  - **Routes 工作台**：路由页改为「总览 / 按模型」两种工作区视图；总览按请求入口汇总拓扑，按模型视图拆开单模型接线。
  - **未接线模型**：尚无启用请求入口的模型单独成组，可从拓扑连线直接补 Surface / 路由组 / 上游。
  - **路由编辑**：每日时段窗口与自定义参数编辑体验整理（含参数折叠、时段新增入口）。
  - **供应商管理**：列表改为卡片网格，支持按状态 / 协议筛选（URL 可回放）；卡片展示密钥状态与路由数；编辑弹窗按协议分页配置 endpoints（含 `responses`）。
  - **Playground / Simulator**：增加 OpenAI Responses 联调入口，可与 Chat 切换。
  - **模型预设**：新增 `gemini-3.7-flash`、`glm-5.3`、`grok-4.6`、`grok-imagine-image-2.0`；同步 DeepSeek V4 Pro 正式版规格，并为 Grok 4.5 / 4 系列补齐 200K 上下文阶梯价。
  - **根路径**：`/` 重定向到 `/dashboard`，避免开发态立刻 `redirect()` 触发的 Turbopack 红屏。

  ### Core

  - **OpenAI endpoints**：`providers.endpoints` 增加 `responses` capability，可由 `openai.base` 派生 `/v1/responses`。
  - **供应商列表计数**：`listProviders` 返回 `routes_count` / `active_routes_count`（查询增量，无 schema 变更）。

  ### 文档

  - **用户接口**：补充 `POST /v1/responses` 请求体、`previous_response_id` 约束与错误码。
  - **功能 / 配置 / 生命周期**：功能地图、路由拓扑与流式计费说明纳入 Responses。
  - **文生图目录**：收录 `grok-imagine-image-2.0`。

  ### 升级说明

  - **数据库迁移**：无
  - **发布顺序**：更新 proxy / admin / migrate 三镜像后滚动重启即可。
  - **配置变更**：启用 Responses 时，为对应 Provider 配置 `endpoints.openai.responses`（或依赖 `openai.base` 派生），并为模型创建 `openai` + `responses` 请求入口与同协议 `passthrough` 上游。
  - **兼容性影响**：既有 Chat / Messages / Gemini / Images / Audio 入口不变；Responses 为增量能力。已导入的旧模型行不会被静态目录覆盖，改价需删后 re-import 或 PATCH。
  - **建议操作**：在 Admin 导入新模型预设；为需要 Responses 的模型挂路由后，用 Playground / Simulator 与 `POST /v1/responses` 冒烟，并回归 chat / messages / gemini / images / audio。

## 2.4.0

### Minor Changes

- [#96](https://github.com/OctaFuse/octafuse-gateway/pull/96) [`6f46220`](https://github.com/OctaFuse/octafuse-gateway/commit/6f46220bb378daadef9278634f23beb9a228064e) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.4.0 新增 DashScope 原生 ASR/TTS 与实时音频能力，并将 Admin 认证从单一 `MASTER_KEY` 升级为具名 Admin API Keys；Routes Flow 粘滞运维体验同步增强。

  ### Proxy

  - **DashScope 音频路由**：支持经 OpenAI 兼容面或 DashScope 原生协议调用文件 ASR / TTS，并按适配器转发至百炼上游。
  - **DashScope Realtime**：新增 `GET /v1/dashscope/realtime` WebSocket 入口，透传原生实时 ASR / TTS 事件；Node 运行时补齐 realtime 代理。
  - **音频计费字符**：请求日志新增 `audio_characters`，TTS 按上游有效计费字符独立记账。

  ### Admin

  - **Admin API Keys**：控制台支持具名集成密钥的创建、轮换、吊销与权限；浏览器会话与 Bearer Key 身份分离，Access Keys 管理仅 Console Session 可写。
  - **DashScope 预设与联调**：Qwen Token Plan / Provider 导入增加 DashScope 音频端点与 ASR/TTS 模型目录；Playground 支持 DashScope realtime 联调；路由列表隐藏上游端点噪音展示。
  - **粘滞运维 UX**：Routes Flow 增强粘滞绑定摘要、刷新、用户数与拓扑默认密度等运维可视能力。
  - **阿里云 TTS 定价**：修正 Aliyun TTS 单价，并补充 CosyVoice 3.5 预设。

  ### Core

  - **迁移 0022**：`api_key_request_logs` 增加 `audio_characters`（D1 / Postgres / MySQL）。
  - **迁移 0023**：新增 `admin_api_keys` / `admin_sessions`，并将历史 `system_config.MASTER_KEY` 复制为全权限 Key `legacy-master`。
  - **迁移 0024**：删除遗留 `system_config.MASTER_KEY` 配置行。
  - **迁移 0025**：为 `user_audit_logs(actor_id, created_at)` 增加检索索引。

  ### 文档

  - **DashScope 音频架构**：新增 [dashscope-audio.md](./docs/developers/architecture/dashscope-audio.md)。
  - **Admin 认证**：更新 Admin API / Cloudflare 部署说明中的具名 Key 与 `legacy-master` 轮换指引。

  ### 升级说明

  - **数据库迁移**：必须应用 **0022**–**0025**；三种数据库语义一致。
  - **发布顺序**：维护窗口内先备份 → 执行迁移 → 立即部署同一版本的 Proxy / Admin / migrate；禁止新旧版本混跑（尤其 0023/0024 认证切换）。
  - **配置变更**：部署后尽快在 **系统集成 → 集成密钥** 为外部系统创建最小权限 Key，更新其 `GATEWAY_MASTER_KEY`（或等价变量），再轮换/吊销 `legacy-master`；Bearer Key（含 `*`）不可管理 `/admin/access-keys/*`。
  - **兼容性影响**：客户端推理 URL 不变；旧 `MASTER_KEY` 值在迁移后仍可通过 `legacy-master` 调用 Admin API，直至吊销。
  - **建议操作**：验证 Admin 登录、具名 Key 权限、DashScope ASR/TTS/realtime 冒烟，以及 chat / messages / gemini / images 既有协议回归。

## 2.3.0

### Minor Changes

- [`819588f`](https://github.com/OctaFuse/octafuse-gateway/commit/819588fe644519d0f95449c7867a052b8ce54514) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.3.0 恢复 Route Pool Provider Sticky Routing，并将路由策略展示名与持久化 ID 对齐为 `hash_affinity` / `weight_priority`；Admin Routes Flow 同步增强粘滞绑定运维与拓扑可视化。

  ### Proxy

  - **Provider Sticky Routing**：Route Pool 可启用跨 isolate / 多实例共享的用户粘滞绑定（idle TTL 滑动、epoch 失效、失败解绑语义）；绑定命中时优先尝试粘滞目标，再进入 priority 层排序。
  - **route_trace.sticky**：请求日志可观测 `lookup` / `attempted_target` / `result`，便于对照 Prompt Cache 收益与 failover 成本。
  - **策略 ID 对齐**：运行时仅接受 `hash_affinity`、`weighted_random`、`weight_priority`、`weighted_round_robin`（原 `cache_affinity` / `fixed_order` 无别名）。

  ### Admin

  - **Sticky 运维**：Routes Flow 支持按 Pool 开关粘滞、配置 TTL、查看绑定分布 vs 权重、按用户解绑、整池 invalidate（epoch bump）。
  - **拓扑可视化**：Route Model Flow / Overview / Workspace Header 强化路由拓扑与策略来源展示，便于运维核对层内排序与 Failover。
  - **策略选择器**：全局、Pool、priority 层统一展示新策略 ID 与中文/多语文案。

  ### Core

  - **迁移 0020**：`route_pools` 增加 sticky 配置列，新增 `route_pool_sticky_bindings` 表（D1 / Postgres / MySQL）。
  - **迁移 0021**：将持久化策略 ID `cache_affinity` → `hash_affinity`、`fixed_order` → `weight_priority`（含全局、Pool、`tier_strategies`、模型 `route_policy`）。

  ### 文档

  - **Sticky cutover**：新增 [route-pool-sticky-routing-cutover.md](./docs/operators/migrations/route-pool-sticky-routing-cutover.md)。
  - **策略展示 ID cutover**：新增 [route-strategy-display-ids-cutover.md](./docs/operators/migrations/route-strategy-display-ids-cutover.md)。
  - **参考与 API**：更新 route-strategies、Admin API、README 多语言说明中的策略 ID。

  ### 升级说明

  - **数据库迁移**：必须应用 **0020** 与 **0021**；三种数据库语义一致。
  - **发布顺序**：维护窗口内先备份并暂停 Proxy 流量与 Admin 配置写入 → 执行迁移 → 立即部署同一版本的 Proxy / Admin / migrate；禁止新旧版本混跑（尤其 0021 无旧 ID 别名）。
  - **配置变更**：外部自动化写入的路由策略 ID 须同步改为 `hash_affinity` / `weight_priority`；Sticky 默认关闭，需在 Admin 按 Pool 显式启用。
  - **兼容性影响**：客户端推理 URL 不变；写入旧策略 ID 将 `400`；未迁移数据在新代码下会被视为非法并回退默认策略。
  - **建议操作**：部署后验证 Sticky 开关/TTL/解绑、全局/Pool/层策略保存与非法旧 ID 拒绝，以及 chat / messages / gemini / images / audio 各协议冒烟。

## 2.2.0

### Minor Changes

- [`57cbd07`](https://github.com/OctaFuse/octafuse-gateway/commit/57cbd0721601104dcfbee7313b62e45d2c89905c) Thanks [@dyc87112](https://github.com/dyc87112)! - OctaFuse Gateway v2.2.0 统一 Gemini Generate Content 路由语义，并将路由策略配置升级为可按 priority 层覆盖的 canonical 策略体系。

  ### Proxy

  - **Gemini operation 收敛**：公开 Surface 与上游 Target 统一使用 `models.generate`，流式与非流式请求共享同一 Route Pool；真实 wire action 继续使用 `generateContent` / `streamGenerateContent` 并写入 `route_trace.gemini.action`。
  - **Canonical 路由策略**：仅接受 `cache_affinity`、`weighted_random`、`fixed_order`、`weighted_round_robin`；不再接受 `affinity`、`strict`、`round_robin`。（后续 Unreleased / 0021 已再改为 `hash_affinity` / `weight_priority`。）
  - **按层策略**：Route Pool 可通过 `tier_strategies` 为不同 priority 层设置独立排序策略，未覆盖的层继续使用 Pool / 模型 / 全局策略。

  ### Admin

  - **Routes 策略编辑**：全局、Pool 与 priority 层统一使用可视化策略选择器；每层可查看实际策略来源与 Failover 规则。
  - **Provider Gemini 配置**：新配置优先写入单一 `models.generate` URL 模板（`{model}:{action}`），无法安全合并的历史双模板会保留并提示复核。
  - **Agent Tools Provider 卡片**：通过卡片与右侧抽屉维护凭证及 Standard / Charged / Metered 三账本单价，支持“仅保存配置”与“保存并启用”，并提示未保存、缺凭证、不可用和亏损定价状态。

  ### Core

  - **迁移 0017**：合并 Gemini `generateContent` / `streamGenerateContent` Surface，规范化 Target operation，并标记需要人工复核的冲突 Pool。
  - **迁移 0018**：为 `route_pools` 新增可空的 `tier_strategies` JSON 列。
  - **迁移 0019**：改写全局、模型、Pool 与按层配置中的旧路由策略 ID。

  ### 文档

  - **Docker 升级**：补充预构建镜像与本地构建场景的版本更新、迁移、重建和冒烟步骤。
  - **迁移 Runbook**：新增 0017–0019 的发布顺序、校验、冲突处理和回滚说明。

  ### 升级说明

  - **数据库迁移**：必须应用 0017、0018、0019；三种数据库的迁移语义一致。
  - **发布顺序**：备份数据库并暂停 Proxy 流量与 Admin 配置写入，先执行全部迁移，再检查 `[v220-conflict]` Gemini Pool，随后立即部署同一版本的 Proxy 与 Admin；禁止新旧版本混跑。
  - **配置变更**：所有持久化路由策略 ID 会迁移为 canonical 名称；外部自动化写入也必须同步使用新 ID。
  - **兼容性影响**：客户端 Gemini URL 不变；Admin / API 的 Gemini operation 配置改为 `models.generate`。历史 Provider per-action endpoint 模板仍兼容读取，历史路由策略 ID 不再接受。
  - **建议操作**：部署后分别验证 Gemini 流式/非流式请求、全局/Pool/priority 层策略、Tools Active Provider 与三账本日志。

## 2.1.2

### Patch Changes

- [#85](https://github.com/OctaFuse/octafuse-gateway/pull/85) [`9b7a9f6`](https://github.com/OctaFuse/octafuse-gateway/commit/9b7a9f6ddea090970d35f9b71976becd936c73f0) Thanks [@dyc87112](https://github.com/dyc87112)! - 优化 Admin 路由与 Provider 体验，请求日志补充外部系统字段，并修复干净仓库下 Admin 本地开发（Turbopack）无法解析 core 源码的问题。

  ### Admin

  - **路由列表 / 拓扑**：同优先级内按状态、权重与名称稳定排序；因子状态芯片与无障碍文案完善。
  - **路由详情**：自定义参数展示与 tooltip；布局响应式调整。
  - **Provider 卡片**：布局与按钮交互优化；移除未使用的 endpoint 复制入口。
  - **请求日志**：补充展示 `external_system`，便于区分外部系统来源。
  - **本地开发**：修复 Turbopack 下 `@octafuse/core` 源码解析，干净 checkout 可运行 `dev:admin`。

  ### Core

  - **请求日志**：读写路径补充 `external_system` 字段（D1 / Postgres / MySQL）。

  ### 升级说明

  - 数据库迁移：无
  - 配置变更：无
  - 兼容性影响：无（纯增量字段与 Admin UX）
  - 建议操作：更新 proxy / admin / migrate 三镜像后滚动重启

## 2.1.1

### Patch Changes

- [`8e1f634`](https://github.com/OctaFuse/octafuse-gateway/commit/8e1f634d846cc97da4e1e47456e141103fc1d7e6) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy

  - **User+model 熔断**：敏感内容与普通上游 400 共用 `20s → 1m → 3m → 5m → 10m` 退避（不区分请求体）；短路用 code 区分类别（`circuit.sensitive_content` / `circuit.client_error`）。替换原独立 sensitive-content 熔断实现。
  - **Images / Audio**：退出普通 400（`client_error`）熔断，仅保留 sensitive_content 触发。
  - **Failover**：循环内复查已熔断 provider；401/403 provider 冷却由 10min 调整为 5min。
  - **错误码契约**：网关自造 / 熔断 / 上游分类错误增加固定 `code`（`gateway.*` / `circuit.*` / `upstream.*`）与响应头 `X-OctaFuse-Error-Code`；body 既有 `error` 形状纯增量。
  - **诊断**：`gateway.upstream_request_failed` 的 message 附带原始 fetch 错误摘要（与 `route_resolution_failed` 一致），便于客户端与 Langfuse 排查。

  ### Admin

  - **阿里云模型预设**：新增正式版 `qwen3.8-max` 与 `qwen3.7-flash`；同步修正 `qwen3.8-max-preview` 的缓存价 / 模态 / 输出上限；`qwen3.7-plus` / `qwen3.7-max` 的 `max_tokens` 对齐为 `128000`。

  ### 文档

  - 更新 API 与 `proxy-request-lifecycle` / `runtime-data` 说明，覆盖错误码头与 user+model 熔断行为。

## 2.1.0

### Minor Changes

- [`3a53d2f`](https://github.com/OctaFuse/octafuse-gateway/commit/3a53d2f1b3e11308e7d5497b895978d55c37f152) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / Core

  - **Tools / AI Detection**：新增 `POST /v1/tools/ai-detection`（腾讯 TMS 引擎；按字符计费单元扣预算）。
  - **Tools / Pricing**：新增只读 `GET /v1/tools/pricing`（返回工具单价；不含引擎密钥）。
  - **工具三账本定价**：web-search / web-fetch / web-deep-search / ai-detection 统一 **metered / standard / charged**；`cost` 为 charged 兼容别名。
  - **`@octafuse/tool-engines`**：抽出共享引擎客户端包（web-search / web-fetch / web-deep-search / ai-detection）；Proxy 与 Admin Playground 共用，避免 Admin 直接依赖 Proxy 源码。

  ### Admin UI

  - **Tools**：配置页全局 secrets 显隐；调用记录展示 std / charged / metered / profit 与 engine provider。
  - **Request Logs**：区分 agent tools 与上游模型，展示引擎 provider。
  - **Playground / Simulator**：支持 AI Detection 联调。
  - **Providers**：删除时若仍被 `model_routes` 引用则拒绝，避免断路由。

  ### 文档 / 工程

  - 更新用户 / 开发者 / 运维文档与 API 说明（工具定价、AI Detection、route topology）。
  - Docker 构建纳入 `packages/tool-engines`；新增 docker-compose smoke workflow。

## 2.0.0

### Major Changes

- [#74](https://github.com/OctaFuse/octafuse-gateway/pull/74) [`c8b4372`](https://github.com/OctaFuse/octafuse-gateway/commit/c8b4372217383d550cf47874e3c1416de8b54b6f) Thanks [@dyc87112](https://github.com/dyc87112)! - 单键化 Provider（一个 provider 一把 api_key）并引入可切换路由策略。

  **破坏性变更**

  - 删除 `provider_api_keys` 表与 Admin `/providers/:id/keys*` API；密钥写入 `providers.api_key`，启用状态为 `providers.status`
  - 删除网关侧 per-key RPM/TPM/并发软限流与粘性 key 绑定（`models.sticky_config`）
  - `models.sticky_config` 替换为 `models.route_policy`；`model_routes` 新增 `weight`
  - 新增全局 `system_config.ROUTE_STRATEGY`（默认 `affinity`）与四策略：`affinity` / `weighted_random` / `strict` / `round_robin`
  - 新增路由拓扑 v2：`model_surfaces`（公开请求入口）→ `route_pools`（故障转移池）→ `model_routes`（上游 Target）；支持 request / upstream operation、Pool 级策略与路由追踪字段
  - Proxy 调度改为 priority 分层 + 策略排序 + provider 维度熔断；请求日志 `provider_key_*` 列语义改为 provider id/name/fingerprint

  上线前请用 `scripts/db/export-provider-api-keys.mjs` 导出密钥，再依次应用迁移 `0015_single_provider_key.sql` 与 `0016_route_surfaces_pools.sql`。详见 `docs/operators/migrations/single-provider-key-cutover.md`。

### Patch Changes

- [#74](https://github.com/OctaFuse/octafuse-gateway/pull/74) [`58e6383`](https://github.com/OctaFuse/octafuse-gateway/commit/58e6383c7439fcc72ed5539af299c6c701121f36) Thanks [@dyc87112](https://github.com/dyc87112)! - Improve Images `/v1/images/edits` client-error diagnostics: reject non-`multipart/form-data` Content-Type with an explicit message (instead of a misleading `Missing model`), and log structured `[Gateway Images] request rejected` fields (`contentType`, `bodyKeys`, `hasModel`, …) for all Images 4xx early exits. Proxy also logs truncated JSON bodies for Gateway-generated 4xx responses.

- [#76](https://github.com/OctaFuse/octafuse-gateway/pull/76) [`6019524`](https://github.com/OctaFuse/octafuse-gateway/commit/601952484c9ca01a5f21d1e4e5e5c79d5e441d8a) Thanks [@dyc87112](https://github.com/dyc87112)! - Fix Admin Docker multi-arch build on `linux/arm64` (Alpine musl): explicitly install `@swc/core-linux-*-musl` after `npm ci --ignore-scripts`, so `next-intl` can load native SWC when evaluating `next.config` under buildx/QEMU.

## 1.11.0

### Minor Changes

- [`6a236f0`](https://github.com/OctaFuse/octafuse-gateway/commit/6a236f02aace3619644a79c7dad96a50ad1f01fb) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / Core

  - **Audio Transcriptions**：新增 OpenAI 兼容 `POST /v1/audio/transcriptions`（multipart；预算预检、OpenAI 路由故障转移；请求日志不落音频二进制）。
  - **Audio 计费双模式**：`pricing_profile.audio_billing_mode` 支持 **`per_second`（按时长）** 与 **`token`（按上游 usage）**；日志 `billing_kind` 为 `audio_per_second` / `audio_tokens`；迁移 **`0014_request_log_audio_billing`**（`audio_duration_seconds`）。
  - **`GET /v1/models`**：`kind` 支持 `audio`（默认仍仅 LLM；`kind=all` 不过滤）。
  - **Provider endpoints**：OpenAI 能力含 `audio.transcriptions`（可由 `base` 派生或显式完整 URL）。

  ### Admin UI

  - **Models / Routes**：Kind 支持 **Audio**；模型表单与路由计费面板支持 Audio 双模式目录价。
  - **Playground / Simulator**：支持语音转写联调（上传音频 → `/v1/audio/transcriptions`）。
  - **Request Logs**：展示 Audio 计费种类与时长 / token 审计信息。
  - **Providers**：端点能力识别含 audio；完善 Provider 身份与导入体验。

  ### 模型 / Provider 预设

  - **Audio**：`openai-audio.json`（`whisper-1` 按秒；`gpt-4o-mini-transcribe` / `gpt-4o-transcribe` / `gpt-4o-transcribe-diarize` 按 token）。
  - **新增**：Claude Opus 5；七牛 / OpenCode / ZenMux 等 Vendor 预设与图标；Catalog 本地化描述与链接；图像模型目录价与文案校正。

  ### 文档

  - 更新 README（多语言）与用户 / 开发者 / 运维文档，覆盖 Audio 双模式计费、Admin 验收与 Cloudflare 部署说明。

## 1.10.2

### Patch Changes

- [#69](https://github.com/OctaFuse/octafuse-gateway/pull/69) [`33941bf`](https://github.com/OctaFuse/octafuse-gateway/commit/33941bf54c8578a50b49c3abc327d956153b0bcf) Thanks [@dyc87112](https://github.com/dyc87112)! - Fix Admin console login being kicked out immediately on plain HTTP (e.g. Docker quickstart): make `admin_session` `Secure` opt-in via `ADMIN_COOKIE_SECURE` instead of always-on ([#36](https://github.com/OctaFuse/octafuse-gateway/issues/36)).

## 1.10.1

## 1.10.0

### Minor Changes

- [`336b292`](https://github.com/OctaFuse/octafuse-gateway/commit/336b2925ea09b74b41f180b6fb67ba4fcfba38ed) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / Core

  - **Tools / Web Fetch**：新增 **web-fetch** 工具接入与调用计费（[#65](https://github.com/OctaFuse/octafuse-gateway/issues/65)）。
  - **Tools / Web Deep Search**：新增 **web-deep-search** 工具接入（含 Firecrawl / Jina 等 Provider）（[#66](https://github.com/OctaFuse/octafuse-gateway/issues/66)）。
  - **Image 计费**：image 模型支持按 **token** 与按 **per image** 两种计费方式（[#63](https://github.com/OctaFuse/octafuse-gateway/issues/63)）。
  - **Images**：客户端取消时按预检扣费回退；上游超时拉长至 5 分钟。
  - **错误排查**：model not found 时输出 model id，便于定位。

  ### Admin UI

  - **Tools**：完善 web-fetch / web-deep-search 配置与文档对齐。
  - **Providers**：新建/编辑页优化；API Key 创建与编辑时可见；OpenAI 协议下 chat/image 通用 `baseUrl` 模板；Import 价格按系统币种显示。
  - **Models**：卡片布局更紧凑；Route 页可直接打开 model 编辑框。
  - **Playground / Simulator**：支持 image 模型两个不同端点的请求测试。
  - **Analytics**：Time range 增加今天/本周/本月快捷选择，默认 today。
  - **国际化**：优化语言切换组件。

  ### 模型预设

  - **新增**：火山方舟 Seedream 系列；千问 token plan；qwen3.8-max-preview（暂对齐 3.7-max）。
  - **重构**：image 模型静态数据独立文件；Seedream 模型名称调整。

  ### 文档

  - 更新 README 与用户/开发者文档，覆盖 web-fetch、web-deep-search 与相关配置说明。

## 1.9.0

### Minor Changes

- [`d2c2ee9`](https://github.com/OctaFuse/octafuse-gateway/commit/d2c2ee943acdb4421102b0dc45eaa0bcef0ce509) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / Core

  - **OpenAI 生图协议**：新增图像生成上游协议支持（[#60](https://github.com/OctaFuse/octafuse-gateway/issues/60)）。
  - **Tools / Web Search**：Proxy 规划工具调用路径；新增 **web-search** 工具，支持多 Provider 与调用计费。
  - **Web Search Providers**：接入 Tavily、腾讯云 WSA、阿里云 Cleversee；优化计费字段命名与配置结构。
  - **`GET /v1/models`**：支持可选 `kind` 参数过滤模型类型（`llm` / `image` / `all`）。

  ### Admin UI

  - **Tools**：新增 Tools 板块，支持工具配置与工具调用查询；完善 web-search 配置页。
  - **Providers**：能力徽章与导入体验增强（OpenAI / Anthropic / Gemini 端点）；`baseUrl` 改造。
  - **Models**：新建/编辑表单同时支持 LLM 与 image 模型；修正 image 模型 pricing / 计费文案；卡片布局紧凑化。
  - **Routes**：编辑页调整「Provider model name」与「Upstream protocol」字段顺序。
  - **Analytics**：Provider 分析页增加缓存命中率统计列；成功率 / 缓存命中率样式区分；计费相关列名国际化（Std → Standard）。

  ### 模型预设

  - **新增 / 修正**：kimi-k3、step-3.7-flash；修正多模型 `context-window` / `max-token` 数据。

  ### 文档

  - 完善计费说明（supplier cost / catalog list price / user charge、日时段调价）。
  - 优化本地开发与 Cloudflare 部署文档、README 快速上手。

## 1.8.0

### Minor Changes

- [`ca03995`](https://github.com/OctaFuse/octafuse-gateway/commit/ca0399517901cebfe73fce5f202121a6eec9d24a) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / Core

  - **动态调价（Pricing Schedule）**：支持按日时段配置计价倍率（如高峰期 2x），计费与审计对齐（[#56](https://github.com/OctaFuse/octafuse-gateway/issues/56)）。

  ### Admin UI

  - **Routes**：日时段调价编辑器与路由计价面板；动态调价配置体验完善。
  - **国际化**：补全未翻译文案，清理无用 i18n 配置；Providers 等页面翻译优化。
  - **Providers**：去掉无用顶部内容，布局精简。
  - **Audio Logs**：筛选项布局与多选筛选（事件来源 / 事件原因）；用户变更详情列优化；修复 metadata 从 null 变为有值时表格不展示的问题。
  - **Playground / Simulator**：页面交互与展示优化。

  ### 模型预设

  - **新增**：gpt-5.6 系列模型静态数据。

  ### 文档

  - 更新 README。

## 1.7.0

### Minor Changes

- [`6845acf`](https://github.com/OctaFuse/octafuse-gateway/commit/6845acf084a4fea71a1d0a8df0034f81de6300f5) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy

  - **5xx 熔断策略**：调整 Gateway 上游 5xx 熔断逻辑；Provider key 已熔断且用户继续请求时直接返回错误，**不再触发告警**（[#41](https://github.com/OctaFuse/octafuse-gateway/issues/41)）。
  - **TTFT 记录**：区分 **reason TTFT** 与 **content TTFT**；修正此前仅按 content 首 token 记录导致 reasoning 场景 TTFT 偏大的问题。
  - **请求日志**：`api_key_request_logs` 增加首 token 等**分析时间**字段；Proxy 侧写入与查询链路对齐（[#52](https://github.com/OctaFuse/octafuse-gateway/issues/52)）。

  ### Admin UI

  - **国际化**：Admin 模块基础 i18n（**中文 + 英文**）。
  - **Analytics**：用户 Usage 行展开查看模型统计；增加 reason / content **TTFT** 展示与处理；Dashboard 大盘优化并移除 **Top Users Trend**；Time range 默认去掉 **90d**，Custom 选择布局优化；业务管理时间统一按**配置的业务时区**展示。
  - **Request Logs**：支持新增分析时间字段的查询与管理。
  - **Reliability**：Provider 列显示 **Name** 而非 Id。
  - **Routes**：左侧 Provider 过滤仅显示 **name**（去掉 id）。
  - **Providers**：API Key **label** 固定宽度，为其他信息腾出空间（[#55](https://github.com/OctaFuse/octafuse-gateway/issues/55)）。
  - **Models**：Import 弹窗支持按**名称搜索**（[#51](https://github.com/OctaFuse/octafuse-gateway/issues/51)）。

  ### 模型与 Provider 预设

  - **新增/更新**：grok-4.5 静态数据；Provider import 预设更新。

  ### 文档

  - 重构文档目录结构；完善本地开发与 Cloudflare 部署说明。

## 1.6.0

### Minor Changes

- ### Proxy

  - **限流、粘性路由与熔断**：Gateway 限流与路由策略优化；Provider 密钥在上游 **429** 时缩短 cooldown，降低并发故障时的级联影响。
  - **错误告警**：告警可选 **UTC+8 发生时间**；摘要格式更清晰。
  - **请求日志**：`api_key_request_logs` 增加 **request id** 与 **message id** 记录。

  ### Admin API

  - **Provider 预设**：新增 **hy token plan** Provider 导入模板。

  ### Admin UI

  - **Providers**：卡片式布局重构；Key 信息维护与 **Import** 流程优化；弹窗支持点击空白处关闭。
  - **Analytics**：Model / Provider Usage 支持行展开查看子维度统计；Provider Usage 点击名称跳转 Request Logs；Token 紧凑显示默认 **Compact**，K/M/B 分级样式区分。
  - **Request Logs**：展示与 request id / message id 对齐；修复 **Time range (UTC)** custom 点击无效（Audit Logs 同步修复）。
  - **Models / Routes**：页面结构与弹出框交互优化。

  ### 模型与 Provider 预设

  - **新增/更新**：Qwen 批量静态数据；hy3；Gemini 3 Flash、Gemini 2.5 系列；Longcat 2.0；Claude Sonnet 5；gpt-5.4-nano 等。

  ### 部署

  - **Cloudflare Workers**：`gen-wrangler` + Build variables 部署模型；`cloudflare-worker/` 多实例 env 与文档完善；修复 Admin OpenNext 与 Proxy 在 Cloudflare Builds 上的构建问题。

## 1.5.0

### Minor Changes

- [`9467578`](https://github.com/OctaFuse/octafuse-gateway/commit/9467578fb50fa09c4f5f563cc71bddb417314d13) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy

  - **敏感内容熔断**（`sensitive-content-circuit-breaker`）：检测到上游敏感内容拒绝时，按 `userId + baseModelId` 进程内短路 3 分钟，避免用户反复提交导致 Provider 封禁。
  - **Gemini 上游**：兼容多种 Provider `baseUrl` 与鉴权方式（含 Vertex 非 query key）；流式 query 参数修正（`applyGeminiStreamQueryParams`）。
  - **错误告警**：按错误类型与延迟分类；告警摘要拆分 model 行；usage 记录增加 model / provider 名称。

  ### Admin API

  - **预算转换**：`POST /admin/users/:id/budget/transition/preview` 与 `.../transition`，支持预览与原子应用（`budget-transition-service`）。

  ### Admin UI

  - **Analytics**：Model / Provider / User Usage 页面优化；Token 紧凑显示增加 `K` 单位；统一 `TimeRange` 组件。
  - **Request Logs**：拆分 **model**（请求 model）与 **route**（实际路由 provider + key）列。
  - **Model Routes**：按协议 + 分组展示卡片；倍率显示、复制按钮与标签样式优化；新建/编辑 route 时 Provider 按 name 排序。
  - **Providers**：列表按 name 升序；编辑页 API Key 维护优化（[#35](https://github.com/OctaFuse/octafuse-gateway/issues/35)）。
  - **Alerts**：告警展示改进。

  ### 模型与 Provider 预设

  - **新增/更新**：Doubao Seed 2.1 Pro/Turbo、Seed Evolving；Kimi K2.7 Code；glm-5.2 等静态数据与定价。

  ### 部署

  - **Docker migrate**：Compose / entrypoint 支持 migrate 一次性 Job 自动执行（[#27](https://github.com/OctaFuse/octafuse-gateway/issues/27)）。

## 1.4.0

### Minor Changes

- ### Schema / 数据迁移

  - **Provider API Key 池**：新增 `provider_api_keys` 表，支持同一 Provider 配置多条上游密钥（`label`、`status`、`weight`、`priority`）；迁移 `0004` 将历史 `providers.api_key` 迁入默认条目；`0005` 移除 `providers.api_key` 列。
  - **请求日志**：`api_key_request_logs` 增加 `provider_key_id`、`provider_key_label`、`provider_key_fingerprint` 字段，便于追踪实际使用的上游密钥。

  ### Proxy

  - **密钥调度**（`provider-key-scheduler`）：按 `priority` 降序分批 failover；同批内 **weighted-random** 选取；单实例内存 **cooldown**（默认 60s）跳过近期失败的 key。

  ### Admin API

  - **Provider 密钥 CRUD**：`provider_api_keys` 的列表、创建、更新、删除；**`reveal`** 接口返回明文密钥（管理端鉴权）。
  - **导入预设**：文档与模板移除 API Key 占位符，改为部署后手动添加密钥的说明。

  ### Admin UI

  - **Provider 密钥管理**：掩码展示、一键复制、明文查看；Provider 页 **Import** 流程优化（[#31](https://github.com/OctaFuse/octafuse-gateway/pull/31)）。
  - **Models**：维护并展示 **input/output modalities**、**released** 日期；卡片增加 **vendor 图标**与悬停样式（[#22](https://github.com/OctaFuse/octafuse-gateway/issues/22)）。
  - **Routes**：支持 **复制配置新建** route（[#21](https://github.com/OctaFuse/octafuse-gateway/issues/21)）；Route Config 去掉按 vendor 分组的卡片布局，增加 vendor logo 与悬浮效果（[#25](https://github.com/OctaFuse/octafuse-gateway/issues/25)）；筛选导航与卡片样式优化。
  - **Gateway / Routes**：编辑区按钮布局调整（Duplicate 等操作更易达）。

  ### 模型与 Provider 预设

  - **新增**：Claude Fable 5、glm-5.2、gpt-5.4-mini 等静态数据。
  - **更新**：阿里云阶梯价调整；Anthropic / ByteDance / Xiaomi 展示名规范化；各 vendor **modalities** 与 **release date** 修正。

  ### 部署注意

  - 须按顺序执行迁移 **`0004_provider_api_keys`** → **`0005_drop_providers_api_key`**（D1 / Postgres / MySQL 均已提供）；先部署能读写 `provider_api_keys` 的代码再应用 `0005`。

## 1.3.0

### Minor Changes

- [#19](https://github.com/OctaFuse/octafuse-gateway/pull/19) [`54b9c7d`](https://github.com/OctaFuse/octafuse-gateway/commit/54b9c7dc70f2960cf09f732e8e32b1652cd5f5b2) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Admin UI

  - **模型页**：新增 vendor 侧边栏筛选；支持 metadata 摘要展示与详情预览模态框。
  - **路由页**：新增 vendor / provider 筛选导航；按 vendor、provider、status 分组与计数。
  - **Provider 页**：移除未使用的操作项，界面更简洁。

## 1.2.0

### Minor Changes

- [`aacee2d`](https://github.com/OctaFuse/octafuse-gateway/commit/aacee2d7060b6c2b45074841bcb62d7b0475ecb5) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / 公开 API

  - **新增 `GET /catalog/models`**：无需 API Key 的运行时模型目录发现；按 active 路由聚合 `upstream_protocol`，支持 `route_groups` CSV 过滤。
  - **重构 `GET /v1/models`**：抽取 `model-list-parse` 与 `public-models` 服务；`model_info` 增加 **`description`**，展示价由 `pricing_profile.tiers` 最低 input 档派生；移除 **`supports_images`** 字段。
  - **上游错误处理**：Chat / Messages / Gemini 路由统一使用 `materializeNonOkResponse`；请求日志 `error_message` 从上游 JSON 体提取更可读摘要。

  ### Admin UI

  - **模型 / Provider 页**：「备注」统一为「**描述**」；Provider 列表拉取后排序。
  - **Provider 复制**：新增复制按钮与 `suggestDuplicateProviderId`，模态框预填源 Provider 配置。
  - **系统配置页**：Master Key / Webhook 支持 Show/Hide；成功提示与错误处理优化。

  ### 模型与 Provider 预设

  - **新增预设**：Tencent（Hy3 preview）、MiniMax M3 等。
  - **更新定价与参数**：DeepSeek、Xiaomi、Anthropic、Google、Moonshot、OpenAI 等 context window / max_tokens / 阶梯价。
  - **预设结构整理**：合并 model preset 导入、精简 `model-vendors.json` 标签、移除未使用的 vendor 文件。

  ### Schema

  - 从 models 相关 API 与 Drizzle/baseline 中移除 **`supports_images`**（仅 baseline 变更）。

  ### 文档与运维

  - **API 文档**：区分公开 **`/catalog/models`**、用户 **`/v1/models`** 与 Admin **`/admin/models`**。
  - **README（中英文）**：本地开发、Docker / Cloudflare 部署与 API Key 配置说明增强。
  - **Zeabur**：migrate 镜像明确为 **一次性 Job**；新增 `zeabur-migrate-once.sh` 与 `docker/entrypoint.migrate.sh` 调整。

## 1.1.0

### Minor Changes

- [`32fbd64`](https://github.com/OctaFuse/octafuse-gateway/commit/32fbd6495714fc82765d720a341ed0498b4b9d31) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Proxy / 用户 API

  - **`GET /v1/models`**：支持按 `route_groups` 查询参数筛选；未传时默认仅返回 `default`/`free` 路由组（兼容 Agent 拉列表）；响应 `model_info` 增加 **`route_groups`** 字段。
  - **`GET /v1/me`**：新增 `resolveMeMetadata`，**优先返回 `users.metadata`**，Key metadata 作回退/补全。
  - **可观测性**：Node 运行时记录未处理 rejection/异常；OpenAI/Anthropic/Gemini egress 在 writer 关闭时的非致命错误写日志。

  ### Admin API（`/api/admin/*`）

  - **`GET /admin/users`**：列表支持 `sort` / `order`（`budget_spent`、`budget_max`、`budget_base`、`budget_reset_at`、`created_at`），服务端校验白名单与 NULL 排序规则。
  - **`GET /admin/keys`**：列表支持 `sort` / `order`（`budget_spent`、`budget_reset_at`、`created_at`）。
  - **创建用户**：识别外部系统 + 邮箱唯一约束冲突，返回明确错误（不再笼统 500）。
  - **分析/统计**：统一 API 与 DB 的日期范围处理（`shared.ts` 日期工具）；补充 core 单测与 `npm run test` 入口。

  ### Admin UI

  - 重构 **网关密钥** 与 **用户** 列表/详情：预算周期与重置标签格式化、金额展示更稳健（`coerceMoneyAmount`）、Key 状态色块、用户 metadata 摘要、列表点击排序等。
  - **Provider/Model 预设**：新增 Ollama、OpenRouter、SiliconFlow、火山方舟 Agent Plan、百炼 Coding Plan、小米 MiMo Token Plan、Gemini 3.5 Flash 等；修正 DeepSeek/MiniMax base URL；vendor id 去掉 `-official` 后缀以统一导入目录。

  ### 文档与运维

  - README（中英文）大幅扩充：架构、快速开始、调试沙箱/客户端模拟器、相对 LiteLLM 等方案的优势说明。
  - 文档：`octafuse-docs` → **`octafuse-website`** 链接；Proxy 转发失败可选 **企业微信/飞书 Webhook** 告警（`ALERT_WEBHOOK_*`，见 admin API 文档）；Cloudflare 部署与 D1 database id 同步；`.gitignore` 忽略 `data/`。

## 1.0.2

### Patch Changes

- [`a6b0107`](https://github.com/OctaFuse/octafuse-gateway/commit/a6b0107d5dd5e84423d9528da1a0165db56160d8) Thanks [@dyc87112](https://github.com/dyc87112)! - 1. 调整 dockerfile 的位置以适应一些 PaaS 的自动化部署流程 2. 优化 dockerfile 中的安全漏洞问题 3. 优化 docker example 文件

## 1.0.1

## 1.0.0

### Major Changes

- [#12](https://github.com/OctaFuse/octafuse-gateway/pull/12) [`6c86fc5`](https://github.com/OctaFuse/octafuse-gateway/commit/6c86fc5afb480e0345b3e67a4a80e57d7fa14ced) Thanks [@dyc87112](https://github.com/dyc87112)! - ### Database & schema (D1 / Postgres / MySQL)

  - Rewrote engine baselines and Drizzle schema: add **`users`** table, slim **`api_keys`** (drop budget fields from keys), rename/replace legacy audit storage with **`user_audit_logs`** (user budget audit), add **`user_id`** on **`request_logs`**, and align analytics SQL.

  ### Core services & write paths

  - Introduce **`user-service`** (`getOrCreateUser`, budget reset, plan updates) and slim **`key-service`** to create/revoke/rename keys only.
  - Route critical writes through **`updateUserBudgetWithAuditTx`** and **`insertRequestUsageAndChargeTx(userId)`**; use conditional **`UPDATE`** on Postgres/MySQL to guard concurrency.
  - Add **`UsersRepository`**, **`UserAuditLogsRepository`**, and **`apiKeys.getApiKeyWithUserByKey`**; remove obsolete **`api_keys`** budget helpers.

  ### Admin API

  - Add **`/admin/users`** CRUD and related sub-resources; trim **`/admin/keys`** (no budget on keys); register **`users-service`** in the admin app.

  ### Admin UI

  - Add **`/gateway/users`** list and detail; rework **`/gateway/keys`** (no budget editing, simplified JOIN display); filter **audit logs** by **`user_id`**.
  - Improve user detail (metadata summary, keys), **API Keys** “New Key” flow, **Audit Logs** UX (snapshot field filters, copy, placeholders), and branding/titles.
  - **Create user** now **requires email** when creating without a user id; DB and forms enforce non-null email.

  ### Audit logging & docs

  - Replace legacy user-audit mapping with the **user budget audit** pipeline; remove deprecated mappers and refresh migration / audit docs.

  ### Tooling & housekeeping

  - Add a **client simulator** to exercise proxy requests locally.
  - Docs: README and conventions; fix admin **session expired** event name; GitHub Actions workflow image description tweak.

## 0.2.2

### Patch Changes

- [#10](https://github.com/OctaFuse/octafuse-gateway/pull/10) [`cbcdbec`](https://github.com/OctaFuse/octafuse-gateway/commit/cbcdbec39047e907ac718050a7d90428c7b5c6ce) Thanks [@dyc87112](https://github.com/dyc87112)! - always create and push root **vX.Y.Z** after `changeset tag` (private workspace default skips `v*` tags)

## 0.2.1

### Patch Changes

- [#8](https://github.com/OctaFuse/octafuse-gateway/pull/8) [`ef46a21`](https://github.com/OctaFuse/octafuse-gateway/commit/ef46a216662527fed64084243b1bacc16dfd0adf) Thanks [@dyc87112](https://github.com/dyc87112)! - release pipeline: inject PAT into checkout/git push for tags, add Docker workflow concurrency, embed CHANGELOG section in GitHub Release notes

## 0.2.0

### Minor Changes

- [#4](https://github.com/OctaFuse/octafuse-gateway/pull/4) [`c83fa69`](https://github.com/OctaFuse/octafuse-gateway/commit/c83fa6977568448988805b9a06f976df9b75d732) Thanks [@dyc87112](https://github.com/dyc87112)! - first release

## 0.1.1

All notable changes to this project are recorded via [Changesets](.changeset/README.md) and merged into this file on each **Version Packages** release PR.

## 0.1.0

Baseline before automated Changesets entries; see git history for prior work.
