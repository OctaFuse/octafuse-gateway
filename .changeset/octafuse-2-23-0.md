---
"octafuse": minor
"@octafuse/core": minor
"@octafuse/tool-engines": minor
"@octafuse/proxy": minor
"@octafuse/admin": minor
---

OctaFuse Gateway v2.23.0 统一重构了代理异常分类、故障转移、双层熔断与告警热配置，将上游超时与客户端取消（499）计费策略收口至管理后台热加载，统一 MiniMax 生图协议并新增 Nano Banana 3、Seedream 5.5、xAI Grok Imagine 等多模态适配，优化了管理后台请求去重与目录集成，并将运行时与三镜像升级至 Node.js 24。本版包含 1 条幂等数据迁移 0041，仅影响存在旧版 MiniMax 生图路由的环境。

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
