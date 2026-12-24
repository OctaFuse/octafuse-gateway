---
"octafuse": minor
"@octafuse/core": minor
"@octafuse/tool-engines": minor
"@octafuse/proxy": minor
"@octafuse/admin": minor
---

OctaFuse Gateway v2.25.0 支持按协议同步供应商请求头、按实际权重预览路由分配，并按管理员隔离集成密钥。本次升级包含两项数据库迁移，使用旧脚本建库的 MySQL 用户还需安排重建。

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
