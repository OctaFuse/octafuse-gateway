# Docker 滚动更新：设计与实现

日期：2026-12-17。范围：`feature/issue-300` 当前实现，包含完整流程与边界实测修复。本文件合并设计、实现、接入、CLI 交付及验证结论，作为仓内 Docker 滚动更新的唯一专题文档，涵盖 L1 实现约束和 L2 部署操作。

## 1. 交付目标与范围

**保留管理后台原有更新入口，将 Compose 停机更新改为 Swarm `start-first` 滚动更新，常规发布期间持续服务。** 自动检查仅提示，下载准备和安装都由用户发起。正常流程不开维护、不主动停掉整套服务；确需停机的特殊版本单独说明，并在普通更新执行迁移前拒绝。

本次配套增加就绪检查、连接排空、结算等待、共享限流、更新占用及兼容门禁，均服务于滚动更新。后续修复限于本分支或本需求引入的问题。Cloudflare 独立 CLI 与渐进发布仍属二期。

**“单实例”指一套完整部署，内部代理和后台各两个副本，不是单容器。** 多套独立部署各自更新，版本一致性由用户安排；一套内部的副本由 Swarm 自动替换，新旧版本兼容由产品开发保证。

## 2. 部署结构与接入条件

```text
固定入口 HAProxy ─┬─ 代理 Service：2 副本，可跨节点
                 └─ 后台 Service：2 副本，固定 manager
                              ↓
                       本套原业务数据库

后台 → 独立更新工具 → 镜像准备 / 一次迁移 / 逐服务滚动
             ↓
     manager 本套共享目录：占用、准备结果、进度、旧静态资源
```

- 每套使用独立数据库、Stack、overlay、部署目录和入口；套内共用原库，数据库不随应用滚动。当前有 PostgreSQL/MySQL 实现，生产验证程度见第 7 节。
- 后台、入口、执行器及共享目录固定同一受信 manager；两个后台挂载同一实际目录。代理跨节点使用调度偏好，不保证硬性分散，也不提供控制面自动接管。
- 固定双副本、单次替换一个；需预留临时多一个副本的内存、CPU 和数据库连接。预检检查资源配置，不能替代实际容量评估。
- 首次 Compose → Swarm 由运维安排；基线先接入共享 RPM、就绪和排空能力并应用相应迁移，应用禁用启动自动迁移。
- 协议 `3` 工具独立构建、交付，不依赖 GitHub Actions，也不随应用自动升级。版本来自 GitHub Releases，应用制品限官方仓库、稳定版本和固定摘要。

## 3. 用户操作与执行流程

```text
检查并提示 → 用户准备 → ready（可暂不安装）
→ 确认安装 → 重新预检 → 兼容迁移一次
→ 代理滚动与观察 → 后台滚动与观察 → 最终核验 → 提示刷新
```

| 阶段 | 当前行为 |
| --- | --- |
| 准备 | 核验基线与维护状态；拉取 proxy/admin/migrate，绑定本次拉取的确切摘要并核对镜像记录；检查版本、运行能力、节点架构并逐节点预取；读取兼容声明和只读迁移计划。不迁移、不切流。 |
| 等待确认 | 保存准备指纹，有效期 24 小时，释放准备占用。支持暂不安装（Not now），之后从版本菜单返回。 |
| 安装预检 | 重新取锁，校验安装、备份及滚动确认；复核制品、配置、节点、入口、Service 规格和迁移计划。紧贴迁移前再查全部旧副本就绪，避免使用准备开始时的过期结果。 |
| 迁移与滚动 | 独立迁移容器执行一次，确认目标迁移已全部应用；代理先、后台后。只替换原 Service Spec 中的镜像，以版本索引防止覆盖外部修改，保留业务配置、网络、挂载和端口。逐服务发布前后继续复核平台指纹。 |
| 最终核验 | 两个 Service 均完成，全部目标副本摘要、版本、任务身份及就绪正确，旧任务退出，节点/配置无漂移；入口版本与鉴权准入符合预期。成功后更新镜像记录、释放占用。 |

准备与安装在独立工具容器中执行。收起窗口后页面继续轮询，关闭页面也不取消后台任务；重新打开可查询原任务。完成后提示先保存编辑，再点击刷新页面（Refresh page），不强制刷新。轮询最多自动等待 45 分钟，可重新查询，超时不终止发布。

## 4. 请求交接与关键参数

一次替换一个副本：**旧副本仍服务 → 启动新副本 → 新副本就绪并加入入口 → 旧副本摘除、仅处理存量 → 排空与结算完成后退出 → 继续下一个副本。** 新旧副本在交接期间可短暂共同接流；没有把已有连接搬迁到新副本，也不是先停掉整套旧服务后启动新版。

HAProxy 通过任务 DNS 直连任务地址，主动探测 `/internal/ready` 后分配新请求。就绪接口检查必需表可读并返回任务身份、版本和数据库类型；任务 `running` 或单个 HTTP 200 都不能证明更新完成。

旧任务收到退出信号后：**标记未就绪 → 等待入口摘除传播 → 停止接入 → 排空存量连接 → 必要时关闭连接 → 等待取消、用量与记账 → 关闭数据库池并退出。** 重复终止信号复用同一次排空，不提前退出。

| 参数 | 当前值 |
| --- | --- |
| 滚动策略 | `start-first`、`parallelism: 1`、失败 `pause`、失败比例 `0`；模板逐任务间隔 5 秒、监控 30 秒。 |
| 就绪探测 | 入口间隔 500 毫秒，失败 1 次摘除、成功 2 次纳入；应用缓存 1 秒、单次等待最多 1 秒，未结束的底层查询不重复排队。 |
| 连接排空 | 先留 3 秒摘除传播时间，再等存量连接最多 120 秒；到期 WS 尝试发送 `1012` 并关闭连接。 |
| 结算与退出 | 连接结束后留 5 秒传播余量；代理再等待已跟踪请求/后台任务最多 615 秒，覆盖取消后最高 600 秒的用量收集及记账余量。 |
| 容器退出宽限 | 代理至少 780 秒、后台至少 150 秒；缺失或不足拒绝更新。较长预算用于结算，不延长对外连接期限。 |
| 工具等待 | 单次作业默认 10 分钟，单服务滚动最多 30 分钟，每服务完成后健康观察 30 秒。 |
| 在线迁移 | 显式 `--rolling`：Postgres 锁等待 1 秒、单语句 30 秒；MySQL 元数据锁/行锁等待各 1 秒。普通手动迁移保持原行为。 |

存量 SSE/WS 留在旧实例，不能搬到新实例；超时结束后复用原取消和计费语义，不自动重试已发送的推理。等待任务结束不能证明账务必然成功，未增加通用补偿队列。锁超时用于限制在线 DDL 排队影响，仍可能产生短暂延迟，也不能替代迁移兼容审查。

## 5. 兼容、共享状态与权限

| 项目 | 实现约束 |
| --- | --- |
| 发布兼容 | 目标 `release/swarm-update.json` 必须明确允许起始版本、目标版本、数据库、数据库/回退兼容性及代理先后台后的顺序；默认人工/未审查即拒绝。开发负责 SQL、数据含义、API、旧页面、会话及密钥兼容，破坏性变更通过扩展、过渡、清理完成。 |
| 更新占用 | 本套原子目录锁 `updates/active.lock`，工具校验任务 ID 与执行代次；准备完成可解锁，安装重新取锁。维护写入使用同一把锁并覆盖实际写入，无自动过期抢锁。相同任务重复提交不启动第二次安装。 |
| 进度与证据 | 任务文件原子替换，保留请求、准备指纹、用户确认、阶段、错误及服务变更前后证据。不新增更新控制 SQL 表；损坏或无 owner 的锁阻止继续。 |
| 多副本限流 | 数据库行锁与数据库时钟实现 Key/用户两层滑动 60 秒 RPM；重复拒绝不延长窗口，存储故障不回退进程内计数。使用 `0042_swarm_rate_windows.sql`，仍需评估热点锁与吞吐。 |
| 旧页面 | 静态资源原子归档到共享目录，旧哈希保留，同路径内容冲突拒绝启动，无自动清理；接口兼容另由开发保证。版本提示保留较新的发现信息，避免另一后台副本的空缓存将其清掉。 |
| 权限与凭据 | 仅控制台超管可准备/安装；员工、集成密钥不能发起。工具专用 Key 要求恰好 `config.read/config.write`，当前只读核验。私有仓库凭据转换为 Engine 认证格式，不进入任务状态。 |

## 6. 失败处理与部署边界

| 情况 | 处理 |
| --- | --- |
| 未审查/不兼容版本、准备过期或被改、架构不支持、基线不就绪、人工维护 | 在提交迁移前停止。人工维护不接管、不自动关闭；确认无遗留操作风险才释放占用。 |
| 预取失败、创建/启动响应丢失、执行器异常或操作结果未知 | 停止推进，保留占用与现场。CLI 超时不等于 Docker 操作已停止，不自动重派任务。 |
| 迁移失败、容量不足、Swarm 暂停、旧任务未退出、就绪失败或部署漂移 | 不继续下一服务，不误报成功；迁移启动后按可能已变更处理，保留占用，不自动重跑 SQL。 |
| 人工恢复 | 先确认旧执行器和平台操作已结束、迁移状态已知、旧代码可读当前数据，再处理占用与恢复。不自动回退镜像、不回滚 SQL、不自动续跑；镜像回退不会撤销数据库变更。 |

当前对外状态为 `running / ready / succeeded / failed`，附步骤及 `executionUncertain / manualReviewRequired`；Swarm `paused` 等没有独立产品状态。

运行前提是数据库和宿主机正常、容量充足、版本兼容及入口配置正确。当前另有以下明确边界：

- 节点须 Ready/Active、Engine 与配置版本一致；当前预检遍历 manager 返回的全部节点。普通更新不支持随意改变副本数、端口或拓扑。
- `independentDatabase: true` 是运维隔离声明；同 Swarm 同库 Service 扫描不能识别所有 DNS 别名、其他集群或外部写入者。目录锁不提供跨 manager 接管，也不能防止管理员强删锁后的误操作。
- 专用 overlay 内进程受信，应用端口不公开，入口屏蔽公开 `/internal/` 并覆盖来源地址头。后台 Docker socket 属高权限挂载；CDN/TLS、真实来源地址、Cookie 与同机多套端口需按部署适配。
- 共享目录及凭据要求受保护权限、拒绝符号链接，静态归档依赖硬链接能力。不承诺任意无限长连接不中断，不提供主机故障容灾或强杀后的通用账务恢复。

## 7. 已验证结论与剩余边界

| 验证 | 最新结果 |
| --- | --- |
| 真实后台完整操作 | 点击准备、确认安装、兼容迁移、双服务滚动、收起窗口继续使用、完成提示及刷新均通过；会话保留，4,655 条推理日志与扣费/支出/审计一致。 |
| 受密码保护的 TLS 仓库完整回验 | 通过真实后台 API 贯通发布，迁移一次、单安装器；760 条推理账务一致。8 路并发准备、8 路并发安装各仅一个启动；执行器被杀后保留锁并拒绝新任务。 |
| 慢启动与失败暂停 | Engine 28.3.3＋实际入口/生命周期：35 秒慢启动期间 15,864 次请求零失败、旧 SSE 完整结束；新版不健康暂停阶段另 8,413 次请求零失败。测试启动宽限为 45 秒。 |
| 锁、信号与连接边界 | 真实 Postgres 锁竞争约 1 秒内失败且无结构/历史残留；Linux 重复信号、真实 WS 桥接排空、旧静态资源保留等通过。 |
| 回归 | 全仓类型检查通过；单测 2,590 通过、5 跳过、0 失败；Linux 编排故障测试另测 35 项全过。 |

**本机单套完整流程及上述边界已验证。** 使用真实应用镜像、Swarm、Postgres 与本地 TLS 制品仓库；版本发现和模型供应商由测试夹具模拟。当前观察阶段仍主要检查健康、版本与未授权准入，不具备自动业务错误率/延迟门禁。

真实 GitHub/GHCR 账号认证、物理跨机/异构 CPU、真实供应商长 WS、多标签页/登录切换及 MySQL 账务未完成同等验收。上述结果不能直接等同任意生产环境已获稳定性保证；既有且未被本次改造改变的问题不列为本次整改任务。

代码入口：[更新编排](../../../docker/update/run-update.mjs)、[平台规则](../../../packages/admin/lib/updates/swarm-policy.mjs)、[后台更新服务](../../../packages/admin/lib/services/admin/update-service.ts)、[部署模板](../../../docker/swarm/gateway.stack.yml)、[生命周期](../../../packages/core/src/lib/swarm-lifecycle.ts)。

## 8. 独立 CLI 执行与交付

在受信构建机的仓库根目录使用本地 Docker CLI，不触发远程流水线。以下标签仅为工具版本示例；执行前确认源码和依赖已审查：

```bash
docker build -f Dockerfile.update -t ghcr.io/octafuse/octafuse-gateway-update:3.0.0 .
docker run --rm ghcr.io/octafuse/octafuse-gateway-update:3.0.0 --protocol
docker run --rm --entrypoint docker ghcr.io/octafuse/octafuse-gateway-update:3.0.0 --version
```

协议检查应输出 `octafuse-update:3`。随后在 Linux 容器内运行模拟编排测试，不挂载 Docker socket：

```bash
docker run --rm --entrypoint node \
  --mount type=bind,source="$PWD",target=/workspace,readonly \
  ghcr.io/octafuse/octafuse-gateway-update:3.0.0 --test /workspace/docker/update/run-update.test.mjs
```

工具只在指定 manager 运行，构建产物须匹配该 manager 的 CPU 架构。其他节点上的应用镜像仍须满足集群架构清单；不能由工具单架构推断应用镜像也可单架构。

可以将工具导出后交付至 manager，无需 GitHub 发布权限或 CI artifact：

```bash
docker save -o octafuse-update-3.0.0.tar ghcr.io/octafuse/octafuse-gateway-update:3.0.0
# 在目标 manager，核对交付文件的 SHA-256 后导入。
docker load -i octafuse-update-3.0.0.tar
```

也可由受信运维直接通过 Docker CLI 发布到既定镜像仓库，但本功能不自动推送镜像、不通过 Actions 代做。配置 `OCTAFUSE_UPDATE_HELPER_IMAGE` 后必须预先在 manager 导入或拉取该固定工具镜像；应用更新不自动升级工具。

执行链路固定为：

```text
管理后台创建并确认任务
→ 独立工具 CLI：run-update.mjs prepare <UUID> / install <UUID>
→ Docker CLI / 本机 Engine API
→ 迁移容器与 Swarm Service
```

**Docker 更新的准备、迁移、发布、进度与工具交付均不调用 GitHub Actions，不派发工作流，不查询 run，也不使用 Actions Token 或 artifact。** GitHub Releases 只发现版本，GHCR 只提供镜像；已有项目构建/发布工作流不属于该运行时更新链路，本次文档整理不修改或执行它们。

当前 CLI 是独立执行器入口，接收已授权的任务；不是新增一个绕过后台确认的任意部署命令。协议与任务文件缺失时拒绝运行。

运行时后台创建任务并启动独立工具容器，工具读取本套任务、占用及文件证据。数据库计划和迁移由迁移镜像执行，工具不额外安装 SQL 客户端依赖。关闭页面不影响该容器继续执行。

## 9. 首次接入与固定配置

使用 [Stack 模板](../../../docker/swarm/gateway.stack.yml)、[入口配置](../../../docker/swarm/haproxy.cfg)和[协议配置示例](../../../docker/swarm/swarm.example.json)。模板不是数据库创建脚本，接入前备份并记录原库及卷的实际名称，禁止因 Stack 名称变化意外连接空库。

1. 在经过验证的 Engine 版本建立 Swarm，指定承载控制面的 manager。`swarm.json` 的 `engineVersion` 必须与参与节点相同；节点须 Ready/Active。升级 Engine、增删节点或改变部署规格后重新准备，不沿用旧指纹。
2. 建立专用、可供工具容器加入的 attachable overlay。只允许受信 Gateway、入口和更新工具加入，不能与不受信工作负载共享。应用不发布端口，外部只通过固定入口进入。
3. 预留两个应用的常态双副本容量，以及顺序更新时临时增加一个副本的内存、CPU 和数据库连接数。模板中的资源额度需按负载验证。
4. 按实际数据库类型显式应用迁移，关闭应用的 `AUTO_MIGRATE`，手动部署 Swarm 基线。任务进度和执行占用保存在本套 manager 的部署目录；两个后台副本必须挂载同一个实际目录和 socket。占用使用原子创建的目录及执行代次，不设置自动过期或接管。本期不自动把控制面切换到其他 manager，也不把目录复制当作故障接管。
5. 创建专用集成密钥，**只授予 `config.read`、`config.write`**，用于工具只读核验。控制台超管才能准备/安装；该密钥本身不能启动安装。

部署目录示例：

```text
/opt/octafuse/
  swarm.json
  images.current.yml
  secrets/database.env
  secrets/update-admin-key
  secrets/registry-config.json   # 可选，仅拉取权限
  updates/
```

目录 `0700`，上述文件 `0600`，不允许符号链接。`database.env` 只含以下两行，沿用真实配置但不得提交到 Git：

```dotenv
DATABASE_DRIVER=postgres
DATABASE_URL=postgres://gateway_user:change-me@db.example.com:5432/gateway
```

MySQL 对应使用 `DATABASE_DRIVER=mysql` 与 `DATABASE_URL=mysql://gateway_user:change-me@db.example.com:3306/gateway`。模板也注入相同驱动及连接串，不能把 PG 迁移应用到 MySQL。

`swarm.json` 必须显式设置 `"independentDatabase": true`，表示运维已确认本套独占该业务数据库；同一数据库服务器上的不同数据库可以分别使用。准备和安装都会检查当前 Swarm 的其他 Service，发现相同数据库连接目标即拒绝，用户名或密码不同不视为不同数据库。该检查无法识别 DNS 别名、其他集群或外部写入者，配置声明也不会自动创建隔离。每套必须使用独立的 `SWARM_PROJECT`、`UPDATE_HOME`、overlay 及入口地址。模板固定发布 `8787`、`8789`，直接复制到同一 manager 会产生端口冲突；默认在不同服务器/集群部署，同机多套需另行适配端口并验收。

更新状态不再新增 SQL 控制表，未发布的 `0043_swarm_update_control.sql` 已移除；本次不会删除已有数据库对象。`0042_swarm_rate_windows.sql` 仍须应用：它用于本套代理双副本共享 Key/用户 RPM，不是跨套更新协调。若曾试用旧 SQL 控制版本，须先确认旧执行器已停止、旧占用和迁移历史已核对，再人工安排切换；不能直接删除迁移历史或将目录复制到新 manager 后继续执行。

`images.current.yml` 沿用最小三组件格式：

```yaml
services:
  gateway-proxy:
    image: ghcr.io/octafuse/octafuse-gateway-proxy:vX.Y.Z
  gateway-admin:
    image: ghcr.io/octafuse/octafuse-gateway-admin:vX.Y.Z
  migrate:
    image: ghcr.io/octafuse/octafuse-gateway-migrate:vX.Y.Z
```

将 `vX.Y.Z` 替换为实际对齐版本，运行的两个 Service 必须使用相应镜像的仓库摘要。手动基线部署时设置模板要求的 `NODE_ID`、`SWARM_PROJECT`、`SWARM_NETWORK`、`UPDATE_HOME`、三个镜像及原业务变量。不要把展开后的 Stack 配置输出到日志。后台的关键变量为：

```dotenv
OCTAFUSE_UPDATE_ENABLED=true
OCTAFUSE_UPDATE_STRATEGY=swarm-start-first
OCTAFUSE_UPDATE_HOME=/opt/octafuse
OCTAFUSE_UPDATE_PROJECT=octafuse
OCTAFUSE_UPDATE_NETWORK=octafuse_gateway
OCTAFUSE_UPDATE_HELPER_IMAGE=ghcr.io/octafuse/octafuse-gateway-update:<FIXED_PROTOCOL_3_TAG>
```

socket 挂载相当于授予本机容器管理能力，只对受信管理后台开放。安装工具由 manager 启动，不随后台替换结束；准备目录与容器路径须一致。新增镜像和工具仍需正常构建发布，示例不代表远端已经存在可用标签。
