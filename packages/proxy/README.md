# `@octafuse/proxy`

代理服务（Proxy）运行于 Cloudflare Workers + D1 或 Node.js + Postgres / MySQL，与管理后台共用数据库。

- [公开接口](../../docs/developers/api/public.md)提供健康检查和实例的模型目录。
- [用户 API](../../docs/developers/api/user.md)提供模型调用、额度查询和 REST 工具。远程工具的聚合与授权见 [MCP 网关](../../docs/developers/architecture/mcp-gateway.md)。
- [路由拓扑](../../docs/developers/architecture/route-topology.md)说明请求入口、路由池和上游目标的关系。故障转移和熔断条件见[异常处理矩阵](../../docs/developers/architecture/error-handling-matrix.md)。

管理接口 `/api/admin/*` 由 [管理后台](../admin/README.md)提供。

## 命令（在仓库根 `npm ci` 后）

```bash
npm run dev:proxy          # Worker + 本地 D1
npm run dev:proxy:node     # Node + SQL（根 `.env`）
npm run deploy:proxy
```

文档：[docs/README.md](../../docs/README.md) · [local-development.md](../../docs/developers/local-development.md)
