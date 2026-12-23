# 系统集成指南

本文面向把 Octafuse Gateway 接入自有门户、后台、SaaS 或自动化脚本的开发者。

## 两个 Base URL

| 用途 | 环境变量建议 | 示例 |
|------|--------------|------|
| 用户推理入口 | `GATEWAY_URL` | `https://gateway.example.com` |
| 管理接口入口 | `GATEWAY_MASTER_URL` | `https://gateway-admin.example.com` |

不要把管理请求打到 Proxy。管理 API 由 Admin 提供，对外路径是 `/api/admin/*`。

## 两类 Key

| Key | 用途 | 风险 |
|-----|------|------|
| 集成密钥（Integration Keys；环境变量可沿用 `GATEWAY_MASTER_KEY`） | 调用获授权的 `/api/admin/*` 业务接口。 | 只能放服务端；每个集成独立、最小权限。 |
| 用户 API Key | 客户端调用 `/v1/*`、`/v1beta/*`（含推理、Images、Audio、Agent Tools 与 `/v1/me`）。 | 可发给实际使用方，按用户预算和状态控制。 |

在后台 **系统 → 集成密钥（Integration Keys）** 为每个集成创建独立凭证。按实际调用的管理接口授权，具体映射见[权限表](../../packages/admin/lib/admin-permissions.ts)。

| 操作 | 权限 |
|------|------|
| 为用户签发密钥 | `user_keys.write` |
| 单独创建用户、修改周期额度或发放永久额度 | `users.write` |
| 读取请求日志或用户审计 | 分别为 `logs.read`、`audit.read` |

管理凭证只在服务端使用。当前版本还会校验员工账号的状态和角色权限，升级时见 [0043 归属迁移](../operators/migrations/0043-admin-api-key-owner.md)。

## 最小调用示例

以下请求按 `external_system` 和 `external_user_id` 查找或创建用户，再签发密钥。已有网关用户也可直接传 `user_id`。见[创建 API Key](./api/admin.md#创建-api-key)。

```bash
curl -sS "$GATEWAY_MASTER_URL/api/admin/keys" \
  -H "Authorization: Bearer $GATEWAY_MASTER_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "external_system": "my-saas",
    "external_user_id": "customer-001",
    "email": "user@example.com",
    "name": "default-key"
  }'
```

保存响应中的 `data.user_id`、`data.key_id` 和 `data.key`。**重复提交会为同一用户再签发一把密钥**，请求超时后先核对签发记录。

此接口新建的用户初始周期额度为零。按业务需要更新用户额度或调用 `POST /api/admin/users/:id/wallet/credit`，同一笔加额重试时复用 `external_ref`。用返回的用户密钥替换下方占位值，核对身份和余额后再发起模型请求。

```bash
curl -sS "$GATEWAY_URL/v1/me" \
  -H "Authorization: Bearer sk-your-api-key"
```

## 集成时优先关注的 API

| 目标 | 文档 |
|------|------|
| 创建、更新、删除用户与 Key | [api/admin.md](./api/admin.md) |
| 用户推理、Images、Audio、Agent Tools、模型列表与预算状态 | [api/user.md](./api/user.md) |
| 公开健康检查与目录发现 | [api/public.md](./api/public.md) |

## 数据和语义

- 用户、API Key、预算与审计模型：[architecture/user-keys-data-model.md](./architecture/user-keys-data-model.md)
- 请求生命周期、路由、熔断与 failover：[architecture/proxy-request-lifecycle.md](./architecture/proxy-request-lifecycle.md)
- 流式计费和客户端取消：[reference/streaming-billing.md](./reference/streaming-billing.md)
- 时间与业务时区：[reference/time-and-timezone.md](./reference/time-and-timezone.md)
