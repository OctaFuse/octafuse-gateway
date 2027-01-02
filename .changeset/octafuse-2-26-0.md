---
"octafuse": minor
"@octafuse/core": minor
"@octafuse/tool-engines": minor
"@octafuse/proxy": minor
"@octafuse/admin": minor
---

OctaFuse Gateway v2.26.0 支持从目录添加远程 MCP 服务，并由管理员为每个服务授权一个共享的上游账号。模型可以按输入和输出模态筛选，供应商可以按分类和套餐筛选。本版还接入了 Qwen-Audio 4，修复了 DashScope 原生生图透传少计费的问题。升级前请先执行数据库迁移 `0044`。

### MCP

- **上游 OAuth 2.0**（[#407](https://github.com/OctaFuse/octafuse-gateway/issues/407)）。新建未配置鉴权头的服务或同步目录时，管理后台可以识别上游的授权要求。管理员完成授权后，若上游提供刷新令牌，网关会按需续期。令牌轮换时，进行中的请求仍可沿用原会话。断开授权或删除服务时，网关会尝试撤销上游授权，无法确认时会提示管理员核对。
- **远程服务目录**。点击「添加服务」（Add server）即可选择预设，自动填入上游地址、鉴权头名称和前缀、超时时间及建议的 OAuth 权限范围。也可以手动添加服务。保存时会检查尚未替换的占位符。
- **目录审核**。同步发现新增或变更的条目时，后台会自动打开审核窗口。管理员可在窗口内批量启用新增条目，或逐项核对价格和开放范围。
- **客户端接入**（[#408](https://github.com/OctaFuse/octafuse-gateway/issues/408)）。选择聚合入口或单个服务，再按 API Key 或 OAuth 2.0 生成客户端配置。接入页提供验证步骤，测试对外目录时使用网关用户的 API Key。

### Proxy

- **模型筛选**（[#410](https://github.com/OctaFuse/octafuse-gateway/issues/410)）。`GET /v1/models` 新增可选参数 `input_modality` 和 `output_modality`。例如，`?input_modality=image&output_modality=text` 可筛出支持图片输入和文本输出的模型。同一参数传入多个值时，模型须同时支持全部选项。不传参数时保留原有筛选行为。
- **Qwen-Audio 4**。支持 `qwen-audio-4-asr`、`qwen-audio-4-asr-streaming` 和 `qwen-audio-4-tts`。语音合成支持实时 inference 透传。转写开启说话人分离时，可返回带说话人标记的全部分句。
- **千问生图**。`qwen-image-3.5` 可使用现有千问生图适配器。DashScope 原生生图透传现在根据上游返回的用量按输出尺寸档位和参考图张数计费，与转换入口一致。

### Admin

- **供应商筛选**。供应商列表可组合筛选分类、套餐、状态和协议，筛选条件保存在页面地址中。导入时也能按分类筛选，或只看套餐。后台新增对蚂蚁百灵（Ant Ling）的识别。
- **模型筛选**。模型列表、导入窗口、路由、调试台、模拟器和用户模型预览均可按输入与输出模态组合筛选。模型和供应商列表的筛选栏收起后，仍可查看并清除筛选条件。
- **目录导入**（[#417](https://github.com/OctaFuse/octafuse-gateway/issues/417)）。供应商和模型页的「添加」（Add）按钮直接打开目录，可批量导入或切换到手动添加。手动添加模型时会保留已选的厂商和模型类型。
- **服务管理**。REST 和 MCP 服务页统一了目录与详情布局，可从服务详情查看调用记录。MCP 连接设置按鉴权方式展示连接信息、测试结果和重试入口。

### 目录与依赖

- **静态目录**。模型、供应商、厂商、供应商模型映射与远程 MCP 服务预设统一在 Gateway 的 `catalog/` 维护。目录变更推送到 `develop` 后自动同步至官网，单独更新目录无需发布网关镜像。
- **运行时依赖**。更新 `ws` 和 `hono`，修复已披露的依赖安全问题。

### 升级说明

1. **先迁移，再更新服务**。从 v2.25.0 升级时，先备份数据库，在 D1、PostgreSQL 或 MySQL 上完成 [0044 上游 MCP OAuth 授权存储](https://github.com/OctaFuse/octafuse-gateway/blob/v2.26.0/docs/operators/migrations/0044-mcp-upstream-oauth.md)。即使暂不启用 OAuth，也要先迁移。新版 Admin 和 Proxy 读取 MCP 服务时都会访问新增列。三个镜像统一使用 `v2.26.0`，无需新增环境变量。
2. **核对授权范围**。全部实例更新完毕并确认原有静态鉴权服务仍可同步目录后，再启用[上游 OAuth](https://github.com/OctaFuse/octafuse-gateway/blob/v2.26.0/docs/developers/architecture/mcp-gateway.md#上游-oauth-20)。同一服务的调用者共享上游账号的权限、资源和额度，请在授权时核对工作区和权限范围。客户端登录网关的 OAuth 仍单独配置。上游凭据以明文 JSON 存入数据库，请限制数据库、备份和导出文件的访问权限。
3. **核对生图费用**。模型定价配置了 `by_size` 或 `image.input` 时，DashScope 原生透传的 2K 输出或带参考图的请求可能比升级前扣费更多。建议抽查这两类请求的用量和账单。
4. **回滚前停用依赖上游 OAuth 的服务**。旧版仅按静态配置发送请求。回退应用时可以保留新增列。若恢复数据库备份后上游刷新令牌已轮换，需要重新授权。
