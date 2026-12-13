# Quick `curl` checks

Assume the Proxy listens on `http://127.0.0.1:8787` (default for local Worker or Node). Replace placeholders with real values from your Admin / database.

## Health

```bash
curl -sS http://127.0.0.1:8787/health
```

## Chat completion (OpenAI-compatible)

Use an API key you created in Admin (`sk-…`) and a **route model id** that matches your configured model route.

```bash
curl -sS http://127.0.0.1:8787/v1/chat/completions \
  -H "Authorization: Bearer sk-your-api-key" \
  -H "Content-Type: application/json" \
  -d '{"model":"your-route-model","messages":[{"role":"user","content":"Hello"}]}'
```

## Agent Tool (Web Search)

This requires an Active Web Search provider configured in **Admin → Tools → Configuration**:

```bash
curl -sS http://127.0.0.1:8787/v1/tools/web-search \
  -H "Authorization: Bearer sk-your-api-key" \
  -H "Content-Type: application/json" \
  -d '{"query":"Octafuse Gateway","count":5}'
```

## Admin API

In **System → Integration Keys**, create a key with `config.read` for this check. Set `GATEWAY_MASTER_KEY` in your local shell. The Admin service listens on port 8789 in the local Docker setup.

```bash
curl -fsS http://127.0.0.1:8789/api/admin/business-timezone \
  -H "Authorization: Bearer $GATEWAY_MASTER_KEY"
```

Expect HTTP 200 and the business time zone. See the [integration guide](../docs/developers/integration.md) for key permissions and server-side configuration.
