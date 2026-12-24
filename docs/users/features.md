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

两个入口都用模拟用户在浏览器中演示每次请求的首选供应商（Provider），不会发送上游请求。每家供应商旁的数字只统计本次演示分配的请求。暂停时保留计数，切换策略或参与演示的目标发生变化时重新计数。

- **系统配置**使用示例供应商和权重。「权重优先」（Weight priority）每轮模拟主备切换，A、B、C 依次接收 9、2、1 次请求。这些次数取决于示例中的故障时长，实际策略没有固定分配比例。
- **路由配置**使用当前路由池和优先级层的实际供应商与权重。只纳入已启用且匹配请求入口的目标，跳过已停用或密钥为空的供应商。列表筛选不影响预览。同一家供应商有多个目标时，分别显示权重，合并统计请求数。同名账号会附带供应商类型。只有一家可用时，所有策略都选它。没有可用供应商时，弹窗会提示本层暂无可用供应商。

通配入口（`*`）下，不同端点可能有不同的候选目标或继承策略。列表中的「按端点继承」（Inherit by operation）表示模型配置了端点级策略。可在「演示端点」（Preview operation）中切换查看。例如，A 接受所有操作，B 只接受 `chat`，那么 `chat` 可选 A 和 B，`responses` 只能选 A。如果某个操作已有启用的精确入口，通配预览会排除该操作。切换演示端点不会修改配置，保存策略仍作用于整个优先级层。

路由配置中的演示按以下方式计算。

- **加权轮询（Weighted round-robin）**从演示起点开始。多家供应商且一轮超过 4 次请求时，可点击「跑完本轮」（Finish round）补齐剩余计数并暂停。轮末按钮变为「再跑一轮」（Run another round），点击后累计完整一轮并暂停。
- **加权随机（Weighted random）**显示各家成为首选的概率。短期累计次数可能偏离该比例。
- **哈希分配（Hash affinity）**使用三个模拟用户，结果只代表这三个用户。
- **权重优先**始终选择权重最高的可用目标，不模拟故障。

预览不读取线上轮询进度、供应商粘性绑定或实时熔断状态，也不验证密钥能否成功调用上游。

供应商粘性在策略排序前检查有效绑定。详见[路由拓扑](../developers/architecture/route-topology.md)、[策略与粘性](../developers/reference/route-strategies.md)和[故障转移与熔断](../developers/architecture/error-handling-matrix.md)。

## 适合的使用方式

个人使用从[客户端接入](./connect-clients.md)开始。团队可按[配置顺序](./configuration.md)为成员分配密钥和额度。业务系统可以按[系统集成指南](../developers/integration.md)关联外部用户、同步预算并拉取审计数据。
