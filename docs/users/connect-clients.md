# 客户端接入

先按[配置指南](./configuration.md)建立路由并签发用户 API 密钥。示例使用本地代理服务（Proxy），请把 `sk-your-api-key` 和 `your-route-model` 换成用户密钥和网关模型 ID。只运行与已启用的请求入口匹配的示例。客户端无需持有上游凭证或管理密钥。

SDK、IDE 与命令行客户端的配置步骤见[官网接入指南](https://octafuse.dev/zh/docs/guides/clients/)。请求字段和响应格式见[用户 API](../developers/api/user.md)。

## OpenAI 兼容

Base URL 指向代理服务：

```text
http://localhost:8787/v1
```

请求示例：

```bash
curl -sS http://localhost:8787/v1/chat/completions \
  -H "Authorization: Bearer sk-your-api-key" \
  -H "Content-Type: application/json" \
  -d '{"model":"your-route-model","messages":[{"role":"user","content":"Hello"}]}'
```

Responses（需为模型配置 `openai.responses` 请求入口与同协议上游）：

```bash
curl -sS http://localhost:8787/v1/responses \
  -H "Authorization: Bearer sk-your-api-key" \
  -H "Content-Type: application/json" \
  -d '{"model":"your-route-model","input":[{"role":"user","content":"Hello"}],"stream":false}'
```

用同一密钥请求 `GET /v1/models` 检查可见模型。默认仅返回语言模型，向量使用 `?kind=embedding`，`?kind=all` 可取消类型筛选，路由组的筛选仍然生效。公开的 `GET /catalog/models` 无需密钥，门户展示用户折扣时见[系统集成](../developers/integration.md)。

图片、语音和向量请求见[用户 API](../developers/api/user.md)，其中包括[百炼原生语音识别示例](../developers/api/user.md#dashscope-同步-asr-http-透传)。原生协议支持范围见[上游能力清单](../developers/reference/native-provider-coverage.md)。REST 工具可以直接运行 [Web Search 示例](../../examples/quick-curl.md)。

## Anthropic 兼容

Anthropic 风格接口使用代理服务的 `/v1/messages`，认证可用 `x-api-key` 或 `Authorization: Bearer`：

```bash
curl -sS http://localhost:8787/v1/messages \
  -H "x-api-key: sk-your-api-key" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{"model":"your-route-model","max_tokens":256,"messages":[{"role":"user","content":"Hello"}]}'
```

## Gemini 兼容

Gemini 风格接口使用代理服务的 `/v1beta/models/...`，认证可用查询参数 `key`、`x-goog-api-key` 或 `Authorization: Bearer`：

```bash
curl -sS "http://localhost:8787/v1beta/models/your-route-model:generateContent" \
  -H "x-goog-api-key: sk-your-api-key" \
  -H "Content-Type: application/json" \
  -d '{"contents":[{"parts":[{"text":"Hello"}]}]}'
```

流式调用沿用相同认证头，将操作改为 `streamGenerateContent`（通常同时传 `alt=sse`）：

```text
POST /v1beta/models/your-route-model:streamGenerateContent?alt=sse
```

## 查询当前 Key 的预算

```bash
curl -sS http://localhost:8787/v1/me \
  -H "Authorization: Bearer sk-your-api-key"
```

响应中的 `budget_max` / `budget_spent` 表示周期额度，`wallet_granted` / `wallet_spent` / `wallet_balance` 表示永久额度；`total_remaining` 是两部分可用余额之和。`budget_max` 和 `total_remaining` 为 `null` 时表示周期额度不限额。

完整用户接口见 [developers/api/user.md](../developers/api/user.md)。

## MCP

代理服务可以把管理员接入的远程 MCP 服务聚合成一个入口。客户端使用用户 API Key，不需要持有上游密钥。配置前，管理员需要在 MCP 服务（MCP Servers）中同步并启用条目。

Cursor：

```json
{
  "mcpServers": {
    "octafuse": {
      "url": "http://localhost:8787/mcp",
      "headers": { "Authorization": "Bearer sk-your-api-key" }
    }
  }
}
```

只使用某一个已接入服务时，把地址改成 `http://localhost:8787/mcp/{slug}`。

Claude Code 使用同一地址和请求头，在 MCP 配置里选择 HTTP / Streamable HTTP 传输。工具名形如 `{slug}__{原名}`。提示词和资源也可以从该入口读取。架构、计费和审核规则见 [MCP 聚合入口](../developers/architecture/mcp-gateway.md)。
