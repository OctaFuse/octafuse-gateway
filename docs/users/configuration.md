# 管理后台配置指南

先用一个模型和一把用户密钥完成真实调用，再按需设置路由组、折扣和工具。界面操作与截图见[官网产品文档](https://octafuse.dev/zh/docs/)。下面的步骤适用于[本地启动](./quickstart.md)和已部署的实例。

## 1. 先确认实例边界

代理服务（Proxy，本地 `http://localhost:8787`）接收客户端请求。管理后台（Admin，本地 `http://localhost:8789`）提供控制台和 `/api/admin/*`。两者必须连接同一数据库。

上游凭证保存在供应商配置中。客户端使用用户 API 密钥。只有受信任的服务端需要调用管理接口时，才在集成密钥（Integration Keys）中签发最小权限的具名凭证。见[系统集成](../developers/integration.md)。

## 2. 配置供应商

在供应商（Providers）中导入或创建供应商，填入上游凭证，检查端点地址、协议和启用状态。使用自定义端点时，核对上游实际支持的操作。导入预设后仍需填写凭证并配置路由。

[供应商配置步骤](https://octafuse.dev/zh/docs/guides/providers/) · [预设目录来源](../developers/reference/provider-import-presets.md)

## 3. 配置模型与路由

在模型（Models）中定义客户端使用的模型 ID。进入路由（Routes），从默认组 `default` 开始，建立一条完整的[路由](../developers/architecture/route-topology.md)。

### 3.1 选择协议适配器

按客户端要调用的操作选择请求入口（Request Surface）。例如，`/v1/chat/completions` 对应 `openai.chat`，`/v1/responses` 需要单独启用 `openai.responses`。通过[协议适配器](../developers/architecture/adapters-and-drivers.md)匹配上游协议，并核对供应商实际接受的模型名称。

### 3.2 配置路由组、主备和默认参数

将入口指向路由池（Route Pool），添加至少一个可用的上游目标（Upstream Target）。多供应商时先用 `priority` 区分层级，再选择[层内策略](../developers/reference/route-strategies.md)。默认参数的合并规则见[用户 API](../developers/api/user.md#route-默认参数合并)。

### 3.3 配置目录价与峰谷时段

核对计费币种、业务时区和模型计价单位，再设置目录价、时段和倍率。先看价格预览，再用实际请求核对目录标准价、供应成本和用户计费。详见[计费操作](https://octafuse.dev/zh/docs/guides/billing/)和[时间口径](../developers/reference/time-and-timezone.md)。

### 3.4 百炼千问 / 万相生图

按[图像模型说明](../developers/reference/image-models.md)确认模型和操作，再选择[百炼图片适配器](../developers/architecture/dashscope-image.md)。图片生成与编辑分别核对。

## 4. 配置智能体工具（可选）

REST 工具使用独立的 `/v1/tools/*` 入口。在 REST 服务（REST Services）中设置引擎凭证和计价，保存后确认目标引擎已启用。各工具的可用引擎和请求字段见[用户 API](../developers/api/user.md)，最小请求见 [Web Search 示例](../../examples/quick-curl.md)。

接入远程 MCP 服务时，先同步条目、审核并启用工具，再让客户端连接 `/mcp` 或 `/mcp/{slug}`。详见 [MCP 服务与授权](../developers/architecture/mcp-gateway.md)。

## 5. 创建用户与 API Key

在用户（Users）中创建用户并核对可用额度，再到 API 密钥（API Keys）签发用户密钥并保存完整值。业务系统可用 `external_system` 与 `external_user_id` 关联外部用户。额度归属用户，密钥用于鉴权和归集调用。见[身份与密钥](../developers/architecture/user-keys-data-model.md)。

## 6. 验证调用

1. 请求 `GET /health` 检查服务是否就绪，再用用户密钥请求 `GET /v1/me` 检查身份和额度。
2. 在调试台（Playground）直连目标上游，确认端点、凭证和参数。这里不会扣除用户额度，也不会生成用户请求日志。
3. 用模拟器（Simulator）或[真实客户端](./connect-clients.md)发起请求，验证鉴权、路由和记账。实际调用可能产生费用。

### 在调试台验证实时语音识别

选择已配置的实时识别路由，允许浏览器使用麦克风，观察 WebSocket 连接和识别事件。Docker 部署时核对管理后台镜像版本及 `node-server.mjs` 入口，反向代理须转发 WebSocket 升级。详见[百炼语音协议](../developers/architecture/dashscope-audio.md)。

## 7. 日常观察

在请求日志（Request Logs）中按 `X-OctaFuse-Request-Id` 查询，核对实际尝试的上游、返回状态和用量。异常时按[请求生命周期](../developers/architecture/proxy-request-lifecycle.md)、[错误码](../developers/api/error-codes.md)及[流式计费](../developers/reference/streaming-billing.md)排查。

## 8. 系统配置（`/gateway/config`）

调整全局路由策略、上游超时、异常策略和告警前，先核对[系统配置](../developers/reference/system-config.md)的作用范围与刷新时间。上线变更前阅读[维护模式](../operators/maintenance-mode.md)，变更后以新请求验证。
