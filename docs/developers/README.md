# 开发者文档

这里面向三类人：

- 想把 Gateway 接入自己门户、后台、SaaS 或自动化系统的集成开发者。
- 想基于本仓做二次开发的开发者。
- 想给 Octafuse Gateway 提交开源贡献的贡献者。

## 路线

| 任务 | 文档 |
|------|------|
| 用管理 API 接入自己的系统 | [integration.md](./integration.md) |
| 查 Proxy / Admin API 契约 | [api/README.md](./api/) |
| 按标准化错误码处理用户侧失败 | [代理服务错误码](./api/error-codes.md) |
| 接入订阅额度、永久加额与用户审计 | [Admin Users API](./api/admin.md)；[用户与密钥数据模型](./architecture/user-keys-data-model.md) |
| 新增协议适配器或理解百炼图片转换 | [适配器与驱动](./architecture/adapters-and-drivers.md)；[DashScope 生图](./architecture/dashscope-image.md)；其它厂商见 [文生图模型](./reference/image-models.md) 开头的厂商文档表 |
| 查模型类型（LLM / 文生图 / 语音识别 / 语音合成 / 向量）的判定规则、保存校验与新增类型清单 | [模型类型](./reference/model-kinds.md) |
| 查 DashScope / MiniMax / ElevenLabs / 火山方舟哪些官方接口已支持、哪些还没做 | [能力覆盖](./reference/native-provider-coverage.md) |
| 读取模型目录的峰谷价格与后续时段 | [用户模型接口](./api/user.md)；[时间与时区](./reference/time-and-timezone.md) |
| 调试 Node / Docker 下的实时 ASR | [DashScope 音频](./architecture/dashscope-audio.md)；[本地开发](./local-development.md) |
| 启动本地 D1、Node + Postgres 或 Node + MySQL 开发环境 | [local-development.md](./local-development.md) |
| 维护管理后台的员工账号与角色权限 | [设计](./architecture/admin-rbac-design.md) · [角色权限界面](./architecture/admin-role-permissions-ui.md) · [实现](./reference/admin-rbac-implementation.md) · [测试](./reference/admin-rbac-testing.md) |
| 理解运行时、数据库和请求生命周期 | [architecture/](./architecture/)；2.0 路由模型见 [route-topology.md](./architecture/route-topology.md)；适配器与驱动见 [adapters-and-drivers.md](./architecture/adapters-and-drivers.md) |
| 查上游异常分类、故障转移、双层熔断与 Webhook 告警矩阵 | [error-handling-matrix.md](./architecture/error-handling-matrix.md)；对外错误码契约见 [error-codes.md](./api/error-codes.md) |
| 查全局系统配置（`system_config`）、TTL 热生效与并发一致性边界 | [system-config.md](./reference/system-config.md) |
| 查 Docker 不停机更新的设计、实现、CLI 与部署边界 | [Docker 滚动更新：设计与实现](../operators/deployment/docker-update.md) |
| 复用 Docker 更新审阅经验，规划 Cloudflare 独立 CLI 与渐进发布验收 | [版本更新审阅经验](./reference/version-update-review-lessons.md) |
| 查 #300 二期 Cloudflare 独立 CLI、Workers 渐进发布及不停机设计 | [Cloudflare 渐进发布设计（待实现）](./architecture/cloudflare-gradual-update-design.md) |
| 快速审核 Cloudflare 二期需求、流程、边界与验收缺口 | [Cloudflare 不停机更新审核版](./architecture/cloudflare-gradual-update-review.md) |
| 按模块实施 Cloudflare 二期独立 CLI、渐进发布与恢复 | [Cloudflare 设计开发文档（待实施）](./architecture/cloudflare-gradual-update-development.md) |
| 查历史 Cloudflare Actions／维护更新的设计背景 | [历史 Cloudflare 更新设计](./architecture/cloudflare-in-app-update-design.md) |
| 查计费、流式超时、审计、时间、Provider 参数、路由策略、文生图 / 语音转写等行为语义 | [reference/](./reference/)（含 [streaming-billing.md](./reference/streaming-billing.md)、[route-strategies.md](./reference/route-strategies.md)、[image-models.md](./reference/image-models.md)）；Audio 见 [api/user.md「语音转写」](./api/user.md#语音转写audio-transcriptions) |

## 代码边界

| 包 | 职责 |
|----|------|
| `packages/proxy` | 用户推理入口，提供 `/v1/*`、`/v1beta/*`、`/catalog/*`、`/health`。 |
| `packages/admin` | 管理 UI 与 `/api/admin/*`。Proxy 不提供管理接口。 |
| `packages/tool-engines` | Tools 上游引擎客户端（web-search / web-fetch / web-deep-search / ai-detection）；**source-only**，供 Proxy 与 Admin Playground 共用。 |
| `packages/core` | D1 / Postgres / MySQL 仓储、迁移 CLI、共享类型与领域逻辑。 |

贡献前也请阅读仓库根的 [CONTRIBUTING.md](../../CONTRIBUTING.md)、[SECURITY.md](../../SECURITY.md) 和 [docs/CONVENTIONS.md](../CONVENTIONS.md)。
