# 0044 上游 MCP OAuth 授权存储

三库脚本均为 `packages/core/migrations-{d1,postgres,mysql}/0044_mcp_upstream_oauth.sql`，依赖 `0030_mcp_servers.sql`。

## 变更

`mcp_servers` 新增两个可空字段。现有服务的两列初始值均为 `NULL`，静态请求头和目录快照保持不变。

- `upstream_oauth` 以明文 JSON 保存待完成的授权、客户端信息和令牌。请限制数据库、备份与导出文件的访问权限。
- `upstream_oauth_revision` 用于并发更新校验。断开授权或更改上游地址时保留新的版本号，防止较早发起的授权或刷新请求写回旧凭据。

## 部署

1. 备份目标数据库。按部署方式运行对应的迁移命令（`npm run db:migrate`、`npm run db:migrate:pg` 或 `npm run db:migrate:mysql`），确认迁移已执行到 `0044`。
2. 更新管理后台和代理服务的全部实例。两者读取 MCP 服务时都会查询新增列。所有实例共用同一数据库，无需新增环境变量。
3. 确认原有静态鉴权服务仍可同步目录。所有实例升级完成后，再按 [MCP 聚合入口](../../developers/architecture/mcp-gateway.md) 的说明连接需要 OAuth 的上游。

## 回滚

回退前先停用使用上游 OAuth 的服务。旧版应用会忽略这两列，只按静态配置发起请求。回退应用时可保留新增列。恢复数据库备份后，如果上游已轮换刷新令牌，需重新授权。
