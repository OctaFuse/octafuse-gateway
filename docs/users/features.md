# 功能地图

[官网能力总览](https://octafuse.dev/zh/docs/capabilities/)按使用场景介绍支持范围。下面的入口用于核对当前仓库的实现、接口与运行约束。

## 核心组件

代理服务（Proxy）处理模型请求和工具调用。管理后台（Admin）负责配置、授权和查询，两者连接同一数据库。部署组合见[运行时与数据库](../developers/architecture/runtime-data.md)。

## 主要能力

- **模型调用**。从[用户 API](../developers/api/user.md)查找对话、图片、语音和向量入口，按[模型类型](../developers/reference/model-kinds.md)与[供应商支持范围](../developers/reference/native-provider-coverage.md)选择适配器。
- **智能体工具**。REST 工具通过 `/v1/tools/*` 独立调用。接入远程 MCP 服务、审核工具和授权客户端见 [MCP 聚合入口](../developers/architecture/mcp-gateway.md)。
- **用户与计费**。按[用户与密钥关系](../developers/architecture/user-keys-data-model.md)管理调用身份。核对目录标准价、供应成本、用户计费与不完整流的处理时，见[用量与计费](../developers/reference/streaming-billing.md)和[时间口径](../developers/reference/time-and-timezone.md)。
- **管理与审计**。查看[管理 API](../developers/api/admin.md)、[角色权限](../developers/reference/admin-rbac-implementation.md)、[用户审计](../developers/reference/user-audit-logs.md)和[额度审计](../developers/reference/budget-audit-logs.md)。
- **部署和升级**。按[部署索引](../operators/deployment/)选择 Docker 或 Cloudflare，升级前核对[数据库迁移](../operators/)和[维护模式](../operators/maintenance-mode.md)。

## 四种路由策略

请求入口（Request Surface）指向路由池（Route Pool），池内包含可替换的上游目标（Upstream Target）。用 `priority` 区分主备层级，同层候选可按 `hash_affinity`（默认）、`weighted_random`、`weight_priority` 或 `weighted_round_robin` 排序。

在「系统配置」（System config）中设置全局策略。在「路由配置」（Route Configurations）中，点击优先级层的策略名称可查看继承来源。

- **本层覆盖（Tier override）**。选择策略卡片并保存，仅为当前层固定策略。即使选择的策略与上级相同，之后上级的变更也不会影响本层。再次点击已选卡片会保留本层覆盖。
- **继承（Inherit）**。点击「继承」并保存，清除本层覆盖，重新跟随上级配置。

两个入口的动图均使用示例数据。每个供应商旁的数字只统计本次演示分配的请求。暂停演示会保留计数，切换策略后重新计数。

「权重优先」（Weight priority）将同层中权重最高的可用供应商排在首位。演示中，A 接收前 9 次请求。随后模拟 A 不可用，B 接收第 10、11 次请求。第 12 次请求时 A 和 B 都不可用，由 C 接手。下一轮 A 和 B 恢复，计数继续累加。三家的请求数取决于示例中的故障时长，实际策略没有固定分配比例。

供应商粘性在策略排序前检查有效绑定。详见[路由拓扑](../developers/architecture/route-topology.md)、[策略与粘性](../developers/reference/route-strategies.md)和[故障转移与熔断](../developers/architecture/error-handling-matrix.md)。

## 适合的使用方式

个人使用从[客户端接入](./connect-clients.md)开始。团队可按[配置顺序](./configuration.md)为成员分配密钥和额度。业务系统可以按[系统集成指南](../developers/integration.md)关联外部用户、同步预算并拉取审计数据。
