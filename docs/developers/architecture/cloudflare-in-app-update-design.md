# 第三期：Cloudflare 软件内更新与 Docker 双部署设计

> 历史方案，保留旧 Actions／维护更新的设计事实。当前分支开发依据为[独立 CLI 渐进更新设计](./cloudflare-gradual-update-design.md)，接入以[当前运维指南](../../operators/deployment/cloudflare-update.md)为准；本文不可作为现行部署步骤。

日期：2026-12-15。状态：**本分支已实现控制与预上传/激活路径，通过本地验证；真实 Cloudflare 发布尚待隔离实例验收**。文档归类：L1，与更新接口、权限、运行时和迁移行为绑定。

参考用户提供的《Issue #300：三期 Docker / Cloudflare 双部署更新方案》（文件名 `issue-300-docker-in-app-update-research.md`，2026-12-15 修订），并以本次读取的工作区代码为实现基线。分支为 `feature/issue-300`，HEAD 为 `76413f4cd96e5562f3c43147dfab5ece8f9e9ae0`，应用版本为 `2.22.0`，含未提交的第二期实现。仅检出该提交无法复现工作区全部更新代码。

第 1—15 节保留设计时的决策和观察；实施状态、与设计的具体差异及验证结果见第 16 节。当前未提交、推送、触发远端工作流或执行远端迁移。

## 1. 定案与范围

**保留 Docker 第二期功能，为 Cloudflare 新增独立执行器；共用侧栏版本入口、版本发现、准备/安装接口、确认规则和成功判定。**

“双部署”指一个产品分别支持以下完整部署，不指同一实例跨平台混合部署：

| 部署方式 | 业务应用 | 数据库 | 更新执行者 | 状态及排他占用 |
| --- | --- | --- | --- | --- |
| Docker，已有 | 代理与后台容器 | Postgres / MySQL | 协议 `2` 独立工具容器 | 现有主机文件及锁目录 |
| Cloudflare，本期新增 | 代理与后台两个 Worker | 共享的原 D1 | 用户控制部署仓库内的固定 GitHub Actions 工作流 | 原 D1 中受保护的内部控制记录 |

本期不做平台转换、数据库搬迁、后台与代理跨平台组合、自动灰度、自动回滚、自动数据库恢复，也不承诺零停机或流式连接无损。Cloudflare 不增加常驻更新服务器、任务中心、KV 或 Durable Objects。

### 1.1 分级交付

| 优先级 | 必须完成 | 与第二期的关系 |
| --- | --- | --- |
| P0：双部署可用 | Cloudflare 接入、console 授权、明确安装确认、持久任务、原子占用、D1 迁移、双 Worker 发布、实际版本/读库/资源核验及恢复 | Docker 原流程和已有不停服准备功能全部保留 |
| P1：缩短维护窗口 | Cloudflare 源码准备、构建、双 Worker 预上传、D1 只读计划、精确版本激活及漂移复核 | 达到与 Docker 第二期一致的“先准备、后维护”体验 |
| P1：请求量与体验 | Workers 共享发布缓存、按需观察占用、平台文案细化 | 共用现有版本菜单和通知，不另建版本页面 |

P0 可以先在维护内构建和发布，允许维护时间较长；P1 完成后才承诺构建、上传已移出维护。两者都必须使用两次显式操作，不能恢复一次点击直接安装。P0 的 `ready` 仅表示安装检查通过，必须明确“安装时仍需构建发布”，不能沿用“新镜像已下载并校验”。

## 2. 当前实现核对与需纠正的差异

| 当前入口 | 已有事实 | 三期处理 |
| --- | --- | --- |
| `packages/admin/components/layout/VersionMenu.tsx` | 侧栏底部版本菜单；手动说明硬编码 Docker 文档 | 保留位置，按服务端能力显示 Cloudflare 指引 |
| `packages/admin/components/layout/UpdateBlockingDialog.tsx` | 登录发现、准备/安装分离、ready 确认、成功版本匹配后刷新 | 复用交互，平台化文案和新增步骤 |
| `packages/admin/lib/updates/client-update-state.ts` | 版本发现结果合并保留任务/锁，安装检查准备指纹、有效期和确认项 | 保留这些保护 |
| `packages/admin/lib/services/admin/update-service.ts` | Node 执行能力判断；Worker 返回 `enabled:false`；文件和 Docker 执行按需加载 | 增加分派，Cloudflare 路径不能加载 Node 执行模块 |
| `packages/admin/lib/routes/admin/updates.ts` | `status`、`prepare`、按 UUID 安装；旧接口拒绝一步安装 | 保留浏览器契约 |
| `packages/admin/lib/admin-request-runtime.ts` | 显式组装运行绑定，目前没有透传更新配置及 Secrets | 必须同步扩展，不能只改构建环境变量 |
| `packages/admin/app/gateway/config/maintenance-settings.tsx` | 标签可见时每 3 秒查询更新占用 | 未接执行时跳过专用循环；接入后共用全局状态 |
| `scripts/deploy/deploy-instance.mjs` | 可依次远程迁移、发布代理、构建并发布后台 | P0 可复用命令顺序，但要包上授权、锁、维护和核验；P1 拆开构建/上传/激活 |
| `scripts/deploy/gen-wrangler.mjs` | 生成两个 Worker 和 D1 迁移配置；后台运行变量目前仅额外透传代理 URL | 新增白名单配置、构建标识和版本元数据绑定，保留原绑定与设置 |
| `packages/admin/worker.ts` | 已有实时调试 WebSocket 外层入口 | 必须验证生产打包包含它；不能把文件存在等同于已部署 |
| 后台 Wrangler 模板 | `main` 当前为 `.open-next/worker.js`，assets 为 `.open-next/assets` | 控制脚本应生成并验证外层入口配置，兼容 OpenNext build/upload |

**需求冲突按用户最新要求处理：安装弹窗不显示迁移数量、文件列表或 SQL。** 本次读到的组件仍有 `migrationPlan` 数量渲染，文件列表未见。将其列为待纠正差异，本轮不修改该代码；内部迁移计划和指纹继续保留。参考文档及前次页面截图不能替代当前源码核对。

## 3. 统一入口与平台能力

```mermaid
flowchart TD
    U[侧栏版本菜单 / 登录通知] --> A[公共版本发现与更新接口]
    A --> P{服务端识别部署并核对接入能力}
    P --> D[Docker 执行器：现有工具容器]
    P --> C[Cloudflare 执行器：固定 Actions 工作流]
    P --> M[未接入：查版本与平台手动指引]
    D --> R[准备完成，等待明确安装确认]
    C --> R
    R --> I[安装占用、维护、迁移与发布]
    I --> V[双服务实际版本、自身读库、资源与恢复核验]
    V --> S[成功、解锁、页面刷新]
```

部署识别与允许安装分开。`DB`/`ASSETS` 等绑定可证明 Cloudflare 运行环境，但不能证明已授权发布。Docker 沿用原配置；Cloudflare 还需固定实例映射和凭据接入。配置冲突或不支持的组合明确禁用，不自动转另一平台。

建议在 `UpdateStatus` 中增加以下字段，保留原字段：

```ts
deploymentMode: 'docker' | 'cloudflare' | 'unknown';
executionProvider: 'docker-helper' | 'github-actions' | null;
preparationLevel: 'checks' | 'uploaded' | null; // Docker 沿用已有 ready 语义
manualUpdateUrl: string; // 服务端固定白名单地址
capabilities: { prepare: boolean; install: boolean; observeLock: boolean };
```

`enabled` 继续表示安装执行能力，不表示能否检查版本。旧 Docker 任务没有平台字段时按 Docker 解释；不变更 helper 协议 `2`。Cloudflare 控制协议单独版本化为 `controlProtocol:1`，不能冒用 Docker helper 协议。

前端不提交仓库、工作流、账号、数据库、Worker 名、域名或发布 URL。`manualUpdateUrl` 必须为产品认可的 HTTPS 文档地址；Cloudflare 未接入时也不能退回 Docker socket 接入说明。

## 4. Cloudflare 最小接入与信任关系

### 4.1 接入组成

1. 已有两个 Worker 和同一个 D1，先手工部署支持本控制协议的代理、后台。
2. 用户控制的 fork 或部署仓库，固定工作流 `octafuse-cloudflare-update.yml` 和受保护的控制分支。
3. GitHub Environment 固定保存实例映射与发布凭据；一个实例对应唯一账号、D1、两个 Worker 和生产域名。
4. 后台配置开启 Cloudflare 执行，并能触发/查询该固定工作流。
5. 代理与后台均具备受保护的自身读库自检；后台能跨重发布读取原任务记录。

首次接入是手工工作，不能依赖尚无更新接口的旧版把自身升级成支持控制协议的版本。接入后关闭或串行化 Workers Builds 的生产自动发布；人工 CLI 发布也必须遵守同一维护和占用规则，否则安装前发现部署漂移即拒绝。

### 4.2 配置与凭据归属

下列名称为本设计拟新增，当前不可直接配置生效：

| 位置 | 拟新增配置 | 用途 |
| --- | --- | --- |
| 后台运行变量 | `OCTAFUSE_UPDATE_PROVIDER=cloudflare`、`OCTAFUSE_UPDATE_ENABLED=true`、`OCTAFUSE_UPDATE_INSTANCE`、`OCTAFUSE_UPDATE_REPOSITORY`、`OCTAFUSE_UPDATE_WORKFLOW_REF` | 选择固定执行器和实例；工作流文件名固定在控制代码中 |
| 后台 Worker Secret | `OCTAFUSE_UPDATE_GITHUB_TOKEN` | 仅限指定部署仓库的工作流触发/查询凭据，不下发浏览器 |
| 后台 Worker Secret 与 Actions Environment Secret | `OCTAFUSE_UPDATE_CONTROL_SECRET` | 固定回调签名，供执行身份登记、状态和维护动作授权 |
| 代理 Worker Secret 与 Actions Environment Secret | `OCTAFUSE_UPDATE_PROBE_SECRET` | 固定只读自检签名；不能修改业务数据或维护 |
| 两个 Worker 运行变量/绑定 | `OCTAFUSE_UPDATE_INSTANCE`、构建版本与提交、`VERSION_METADATA` | 核对实例、实际应用与 Cloudflare 版本 ID |
| Actions Environment Secret | `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID` | Wrangler 发布和 D1 迁移；只在执行环境使用 |
| Actions Environment 配置 | 原 D1、Worker 名、域名、已有配置清单及配置修订号 | 固定部署目标，覆盖构建输出中的默认目标 |

GitHub 凭据限定部署仓库并具备 Actions 触发与读取所需权限；Cloudflare Token 使用 Workers 发布与 D1 迁移所需权限，不声称平台一定支持单 Worker/单库级全部限制，实际作用范围在接入时核验。普通 Actions `GITHUB_TOKEN` 默认只授予必要的代码读取等权限；发布权限来自单独受控凭据。

Secrets 通过平台 Secret 保存，不写 D1 记录、产物、工作流输入、日志或 Git。签名回调密钥不是普通集成密钥，不因此扩大现有集成密钥的维护权限。浏览器仍只有 console 能发起；员工角色即使有 `config.write` 也不能获得更新执行权。

目标源码与控制脚本分目录检出：控制脚本固定在受信任的控制修订，目标源码固定为正式标签解析出的提交。每次 dispatch 输入只包含 `instance/updateId/mode` 等非敏感固定标识；runner 从受保护的原任务读取目标，不能信任输入附带的任意目标。控制脚本不得被标签目录覆盖，发布令牌不传入无关步骤。

## 5. API、执行登记与幂等

### 5.1 共用浏览器接口

| 接口 | Cloudflare 行为 |
| --- | --- |
| `GET /api/admin/updates/status?check=true` | 仅发现版本及返回轻量能力，不触发构建、预检、发布或维护 |
| `GET /api/admin/updates/status?updateId=<UUID>` | 读取原任务和占用，不检查 GitHub Release，不重新 dispatch |
| `POST /api/admin/updates/prepare` | console 同源请求；验证 `updateId/targetVersion`，原子登记准备并触发工作流 |
| `POST /api/admin/updates/:updateId/install` | 验证四项确认、指纹、有效期和平台；取得安装占用后触发安装工作流 |
| 旧 `POST /api/admin/updates` | 保留 `409 UPDATE_CLIENT_UPGRADE_REQUIRED` |

安装请求沿用 `installationConfirmed/backupConfirmed/downtimeConfirmed/maintenanceTakeoverConfirmed/preparedFingerprint`。首次接受执行返回 `202` 和 UUID；重复同 UUID/相同阶段返回原操作，不再触发。UUID 被另一目标使用时拒绝。未接入合法执行请求仍返回 `UPDATE_NOT_AVAILABLE`。

通用业务状态保留 `running/ready/succeeded/failed` 和 `mode/phase/step`。新增 `queued/checking_source/building/uploading/deploying_proxy/deploying_admin/activating` 等步骤，并同步四语。Cloudflare 执行归属增加 `runner`，同步修正前端及类型判断中现有的 `owner === 'helper'` 假设。

### 5.2 固定内部接口

拟新增单独的 `/api/internal/updates/claim`、`/checkpoint`、`/maintenance`、`/complete`，不借用 console Cookie 或普通 Bearer key。每个接口仅允许固定动作、受限字段和有限请求体，不接受 SQL、脚本、URL 或任意状态覆盖。

回调使用 HMAC，签名覆盖实例、HTTP 方法、固定路径、时间戳、UUID、mode、`runId/runAttempt`、状态修订号、请求体摘要和唯一消息 ID。采用 Web Crypto 校验和有界时钟窗口；状态修订和消息 ID 在 D1 原子校验，重放仅返回原确认，不再次产生副作用。允许签名重试，但相同消息内容不一致即拒绝。

`claim` 首次登记真实 `runId/runAttempt` 前，后台通过 GitHub API 核对仓库、固定工作流、控制分支/提交、触发方式及活动状态；随后比较并交换占用记录，返回本次执行的 `executionEpoch`。两个运行即使收到相同 UUID，也只有一个能领取。重跑不能接管已进入迁移的未知执行；新的 attempt 不自动获得原授权。

`checkpoint` 仅接受合法向前阶段与当前执行 epoch；旧准备 runner 不能覆盖安装状态。`maintenance` 只在约定阶段允许固定开启载荷或 `{enabled:false}`。`complete` 只有恢复证据齐备才能落成功和释放锁，不能由 runner 任意报告 `succeeded` 后直接开服务。

这些内部路由需要独立认证与严格白名单，不能先经过现有要求 session/API key 的 `/api/admin/*` catch-all。路由分离不代表匿名可用；未验签不得读写 D1 更新记录。

### 5.3 dispatch 的不确定结果

先原子写 `dispatch_requested` 和占用，再在请求内执行有界 dispatch；不把关键启动动作仅放进不可靠的内存任务或 `waitUntil`。GitHub dispatch 的响应是否包含 run ID 以锁定 API 版本为准，不依赖其一定返回。

触发响应丢失、runner 未登记或 GitHub 暂不可查时，任务显示“启动结果待确认”，保留 UUID 与占用。查询不能自动重发。runner 签名登记和工作流查询用于核验，不能靠“最新一条 run”匹配任务。确认未启动后可人工处理；未知不因超时自动恢复为可安装。

Actions concurrency 按实例统一准备和安装，`cancel-in-progress:false`，作为第二层保护。它不能代替 D1 原子领取，也不能阻止手工发布；对 pending 被替换、取消、重跑均需按原 UUID 核验。

## 6. D1 控制记录与维护占用

复用原 `system_config`，不为更新创建业务表。拟保留内部命名空间：

| 内部键 | 内容 |
| --- | --- |
| `__OCTAFUSE_UPDATE_CONTROL_V1` | 实例、最新 UUID、活动占用、mode、epoch、修订号及持有状态 |
| `__OCTAFUSE_UPDATE_TASK_<UUID>` | 有界的任务摘要、阶段时间、确认记录、run 证据、准备结果及错误 |
| `__OCTAFUSE_UPDATE_RELEASE_CACHE_V1` | P1 版本缓存与短刷新租约，与安装占用独立 |

任务保留范围限定为最新、活动和未过期 ready；终态摘要有界保留并清理，详细日志放 Actions。不得清理有活动占用或未知结果的任务，不建设历史任务浏览页。

当前系统配置仓储只有普通读写，没有比较并交换。本期新增 D1 专用控制仓储：用带修订号条件的 SQL、检查 `meta.changes`，并在 D1 `batch` 事务中条件更新任务与控制记录。所有关联写必须检查同一个占用/epoch；不能用“先 SELECT，再无条件 UPSERT”模拟锁。控制操作读写应走主库一致性路径；若采用 D1 Sessions，使用 `first-primary`，不从业务缓存或可能滞后的读副本决定安装授权。

同时在普通配置列表中过滤整个内部命名空间，并在通用配置写入服务拒绝这些键。仅 UI 隐藏不足以保护记录；不得借通用配置 API 清锁、伪造 ready 或确认。所有维护写入路径统一校验占用；现有通用配置禁止直接写 `MAINTENANCE_MODE` 的规则继续保留。

占用规则：准备执行时持有，准备完成释放；ready 保留 24 小时而不长期占用；安装时原子重新领取并复核。执行心跳用于显示和诊断，**不是可以自动抢锁的租约**。失联、取消、迁移不明时保留占用，不能凭过期时间开新安装。

Cloudflare 维护校验与 `MAINTENANCE_MODE` 写入应在同一条件事务中完成，防止“检查无锁后另一个请求取锁”的竞态。已有人工维护必须明确确认接管，保存原状态；成功才按确认恢复服务。控制记录读失败时维护写入返回不可确认，不当作无锁。只读状态查询不能写维护或清占用。

## 7. P0：先完成可安装的最小闭环

### 7.1 检查准备

1. 核对当前实例两个实际版本、原 D1、两个 Worker、域名、运行配置、控制协议和凭据接入状态。
2. 从官方正式发布选定版本，将标签解析为固定提交，校验版本文件一致、来源以及目标兼容本控制协议。安装重新检查标签与提交，漂移即拒绝。
3. 记录当前部署 ID、配置修订与指纹、提交、控制协议及准备时间；进入 `ready`，24 小时有效，释放准备占用。
4. 返回 `preparationLevel:checks`，提示“安装检查通过；确认后仍需构建和发布”。不宣称已下载上传，不改变维护或生产部署。

### 7.2 明确安装

1. 原子取得安装占用，校验确认、有效期、固定来源、原生产部署和配置是否变化。
2. runner 领取任务，准备必要的控制工具并再次核对目标资源。P0 允许之后在维护内完成依赖安装和构建，但需如实显示步骤。
3. 记录并开启维护，直接读回；验证代理返回维护状态，确认目标迁移适合当前停写边界。
4. 根据目标提交生成固定部署配置，用原 D1 执行目标迁移；成功后发布代理，再构建和发布后台。沿用现有迁移→代理→后台的依赖顺序，不调用首次初始化脚本。
5. 保持维护，核验两个实际版本、提交/部署证据、各自原库读取、后台页面和静态资源，以及实时入口。
6. 核验通过后申请关闭维护，直接读回并等待代理状态恢复；持久写成功并解锁。浏览器核对响应中的实际后台版本等于目标后整页刷新。

P0 可以组合现有 `db:migrate:remote`、`deploy:proxy`、`deploy:admin` 命令；不能只把 `deploy:cloudflare --migrate` 成功退出当作全过程成功。控制器仍需在每次有副作用之前持久写阶段，发布响应丢失时查询实际部署，不盲目重复迁移或再次发布。

## 8. P1：维护前构建上传，维护内只迁移和激活

### 8.1 准备阶段

1. 取得准备占用；验证实例、原生产部署、配置、正式来源和提交。
2. 在固定提交安装锁定依赖，生成经过白名单合并的生产配置；构建代理及完整 OpenNext 后台。
3. 对原 D1 做只读迁移计划，保存文件哈希、已执行历史与计划指纹，不应用迁移。
4. 代理使用 `wrangler versions upload`；后台使用 `opennextjs-cloudflare upload` 上传完整应用及 assets，保留外层实时入口。
5. 通过平台 API 读取真实版本信息，按本次 UUID/构建标记关联，取得两个精确 version IDs，验证生产 deployment IDs 未变化。不要仅靠解析彩色 CLI 日志或取“最新版本”。
6. 保存准备指纹，置 `ready + preparationLevel:uploaded`，释放准备占用并结束 runner；不长期挂运行等待用户点击。

准备指纹涵盖：实例、账号/D1/双 Worker 标识、正式标签和固定提交、构建工具/控制协议、配置及 Secret 修订、原 deployment IDs、两个 version IDs、目标迁移文件/历史指纹、准备时间及有效期。指纹是完整性标记，不能单独当作身份凭据；来源必须是受认证的控制记录。

安装需要的迁移文件清单和工具锁版本与固定提交绑定。必要产物保存于限定仓库的 Actions artifact，记录 artifact ID 与摘要；保留期覆盖 24 小时并留余量。安装重新获取后先验摘要，缺失则重新准备，不在维护中悄悄换版本重构建。

### 8.2 安装阶段

1. 安装 runner 在维护前取得并核验迁移文件和工具，复查双版本仍存在且可激活、Secret 修订和配置、原生产部署及迁移历史。
2. 开维护并读回。满足目标迁移约束后执行原 D1 迁移。
3. 代理与后台分别激活已记录版本到 `100%`，例如 `wrangler versions deploy <VERSION_ID>@100% --yes`；不能重新 upload/deploy 其他构建。
4. 两次激活不是原子操作。任何一侧失败或结果未知，保持维护并记录实际 deployment/version IDs。
5. 完成第 10 节核验后关闭维护、确认恢复、写成功和解锁。

这条路径不得调用会重新安装依赖、构建和直接发布的整套旧部署命令。安装前若已不属于平台允许部署的版本范围，即使尚未超过本系统 24 小时也必须重新准备。

### 8.3 上传副作用边界

官方支持上传版本而不服务生产流量，但并非所有资源均为版本私有。OpenNext `upload` 会先执行远程缓存准备；当前仓库未启用 R2 增量缓存，若未来启用须验证缓存隔离及必要权限，不能无条件宣称上传不写远程存储。

准备期禁止修改生产域名、路由、现有 Secrets、D1 结构和业务数据。预览版本绑定原 D1 时也能产生真实写入，因此默认不启用公开预览 URL，不在候选版本上执行登录、调试或业务写测试。版本存在、配置和资源清单在准备期验证，业务读写在维护与正式激活后验证。

## 9. D1 迁移与旧写入边界

### 9.1 只读计划

新增 D1 计划器，不能复用 PG/MySQL 的 `schema_migrations` 名称和链规则。默认 Wrangler 历史表为 `d1_migrations`，实际表名、目录和顺序应来自本实例配置及锁定的 Wrangler 版本。

计划仅执行受控 SELECT：读取表存在性与迁移历史，对照目标提交迁移文件的相对名称、排序及内容哈希。未知已执行项、历史不兼容、记录表缺失、读取失败一律阻止安装，不能当作零迁移。本功能面向已初始化实例，缺表应走人工修复或初始化。

**不能把 `wrangler d1 migrations list --remote` 直接当只读计划。** 本地锁定版本 `4.156.0` 的 list 和 apply 都会调用 `initMigrationsTable`，可能执行 `CREATE TABLE IF NOT EXISTS`。P1 必须使用自己的严格只读查询；目录和排序规则通过与 Wrangler 的隔离测试对照验收。

P0 至少在实际迁移前读取并验证固定来源的目标文件、当前历史与适用性；P1 才提供维护前完整准备指纹与安装复查。实际迁移继续使用锁定工具的 D1 迁移实现，记录每文件结果。中间失败时前面文件可能已经提交，不把全部文件视作整体事务。

### 9.2 不能靠维护标志证明完全停写

当前维护守卫有缓存，读配置失败会继续服务；模型列表等只读路由还会放行。`/health` 为轻量探活，不直接证明 DB 可用。既有流式请求、WebSocket、登录/访问时间更新及同库外部写入者也不一定因维护立即停止。

自动更新仅接受已经审查的、与部署过渡期兼容的迁移。P0 必须设置发行适用性清单：如 `automaticUpdate:allowed/manual`、D1 支持、最低控制协议、迁移顺序及兼容性；缺少清单或未审查不能默认安全，先提示手动更新。不要用正则扫描 SQL 自动判断兼容性。

对需要绝对停写、破坏性结构变更、移除旧代码依赖列或特殊迁移顺序的版本，转人工维护。固定等待 5 秒或多点探活都不能证明全球旧 isolate 完全排空。本期不通过新增入口代理或全局排空系统扩大范围。

## 10. 成功门槛：版本、原库、资源和恢复

拟新增受签名保护的代理固定只读自检路径 `/internal/update-health`，以及后台同等自检接口。只允许读自身绑定和固定控制数据，不接受任意 SQL；先验签再读库，响应 `no-store`，未接入时关闭。

自检证据至少包含实际编译版本/提交、`VERSION_METADATA.id`、固定实例标识、是否读到原库中的安装挑战值、最近直接读取的维护状态和迁移历史摘要。runner 在原目标 D1 内为本次任务写入非敏感随机挑战，两个应用各自通过自己的 `DB` 读取并返回摘要，从而排除“runner 查对库，但应用绑定错库”。挑战置于内部控制记录，不写用户表。

| 核验项 | 成功要求 |
| --- | --- |
| 平台部署 | 两个目标 Worker 均只向指定目标版本分配 `100%`，记录真实 deployment IDs |
| 应用身份 | 实际代码版本和提交匹配目标；P1 自检 version IDs 匹配准备记录 |
| 数据库 | 代理和后台各自读取本次原库挑战及实际维护配置，迁移历史符合目标 |
| 后台资源 | 正式域名返回可用后台页面，页面引用的主要 JS/CSS 返回正确资源及内容类型，不能是登录 HTML 代替 JS |
| 实时入口 | 外层实时路径与升级处理正常；在维护中按约定拒绝或允许，恢复后做授权握手回归 |
| 维护恢复 | 关闭响应后直接读回原库，代理自身读库和实际入口状态相符，不以缺少维护头代替数据库成功 |
| 状态 | 无未知副作用、无未完成迁移；最终成功落盘并解锁，前端实际后台版本匹配后刷新 |

常规集成密钥不能获得代理自检以外的权限。自检失败不修改公共 `/health` 的原有语义。只在隔离验收环境创建测试 Key、调用模拟上游及核对请求日志/计费，生产恢复检查不隐式创建收费业务请求。

## 11. 前端、缓存和查询恢复

侧栏保留版本更新（Version updates）、检查更新（Check for updates）和发布说明。Docker 显示镜像下载/容器切换，Cloudflare 显示安装检查、构建、上传与激活；按钮文案不能把 Cloudflare 称为下载镜像。新增文案同步 `zh/en/ja/ko`。

确认弹窗保留当前/目标版本、发布说明、备份与中断确认、必要接管确认及固定提示：**安装阶段服务暂时不可用，安装成功后自动恢复。** 不展示迁移数量、文件或 SQL。“暂不安装”不派发安装。Cloudflare 后续登录/刷新发现 ready 时可保留菜单提醒，不强制重开确认；与 Docker 现有恢复行为的差异须显式测试后调整，不能未经回归统一改写。

浏览器保存 UUID，后台 Worker 重发布后从原 D1 找回同一任务；浏览器断线不终止 runner，不自动重试安装。轮询串行并有请求超时，页面隐藏降低频率，runner 排队和构建允许较长等待；前端等待超时只暂停观察，不能写任务失败或解锁。终态成功必须核对当前请求服务的真实版本，传播中读到旧后台时继续有界等待或明确提示版本不一致，避免刷新循环。

P1 版本检查可复用现有稳定版过滤、整数比较、ETag、5 秒超时、10 分钟成功缓存和失败退避，再在 D1 添加短刷新租约。租约仅控制非敏感版本缓存刷新，可到期重领；与不可自动抢占的安装占用完全独立。普通进度查询不访问 GitHub Release。失败保留旧结果并标明失败时间，不能显示为最新。

维护页保留首次加载、人工刷新及原刷新偏好；没有安装执行能力时不启动专用 3 秒归属循环。有活动或未知执行时共用全局 provider 观察占用，服务器仍负责跨管理员最终保护，不能以 UI 未看到锁作为写维护的许可。

## 12. 配置保留与手动恢复

| 对象 | 设计要求 |
| --- | --- |
| D1 和域名 | 使用固定实例原资源，不能运行 bootstrap 创建新资源或套用默认名称 |
| Worker 绑定和 vars | 从受控实例配置生成完整清单并核对差异；目标代码默认配置不能覆盖部署者设置 |
| 现有 Secrets | 不在更新中轮换；核验保留策略和 Secret 修订，变化后 prepared 失效。`keep_vars` 只涉及 vars，不能当作 Secrets/所有绑定保留保证 |
| 后台运行配置 | 同时修改 Wrangler 生成器、运行绑定类型、`resolveAdminRequestRuntime`、必要的环境回退以及类型 shim，保证新旧后台切换后控制参数仍存在 |
| 入口与 assets | OpenNext 构建、上传和实际部署都使用经过验证的外层入口及资源配置，不漏实时调试入口 |
| 普通发布入口 | 为当前实例接入同一占用检查；强制人工接管必须先查明原迁移/发布结果 |

新配置接入不改写历史发布和迁移事实。现有 Docker 文件、端口、网络、镜像摘要、PG/MySQL 迁移、更新密钥和状态文件都不迁到 D1，不要求 Docker 用户配置 Actions 或 Cloudflare Token。

| 故障 | 处理 |
| --- | --- |
| 准备失败 | 原维护与业务保持，确认 runner 已结束且无生产副作用后释放准备占用 |
| ready 过期、版本消失或配置/生产部署漂移 | 安装前拒绝，重新准备；不得偷偷替换提交或 version ID |
| dispatch 或发布响应丢失 | 标结果不明，按原 UUID/run/deployment 查询，不自动重发、迁移或开维护 |
| D1 迁移失败/结果不明 | 保持维护与占用，记录已完成文件，不继续激活，不反向执行 SQL |
| 只有一个 Worker 发布成功 | 记录实际版本，保持维护；不自动回退另一个应用 |
| 后台无法启动或回调失败 | 原 D1 记录与 Actions 日志仍可查；不把回调缺失当未执行或失败已恢复 |
| 关闭维护响应丢失 | 直接读回；关闭/开启/未知分别记录，无法确认不报成功 |
| runner 超时、取消或强制重跑 | 保留现场，不自动抢锁；人工检查平台状态、D1 历史和维护后按匹配 epoch 处理 |

应用版本回退不撤销 D1 迁移；D1 Time Travel 可能丢失恢复点之后的新写入。本期仅记录人工恢复所需的部署、迁移和配置证据，不自动备份、回滚或恢复数据库。

## 13. 实施拆分与文件落点

下表中的新增路径是拟建文件，不代表当前已存在。

| 阶段 | 改动范围 | 交付物 |
| --- | --- | --- |
| P0-1 | 现有 `types.ts`、`update-service.ts`、路由与 `client-update-state.ts` | 平台能力、执行分派、状态兼容、正确 ready 文案与手动指引 |
| P0-2 | 在 `packages/admin/lib/updates/` 下拟建 `cloudflare-provider.ts`、`cloudflare-update-store.ts`、`github-actions-client.ts` | D1 原子控制记录、实例校验、dispatch/claim 幂等和未知结果 |
| P0-3 | 拟建内部 Next 路由、签名认证、维护仓储；既有配置读写边界 | 固定动作回调、run/epoch/修订号校验、内部键保护、维护原子授权 |
| P0-4 | 拟建 `.github/workflows/octafuse-cloudflare-update.yml`、`scripts/update/cloudflare/` 控制脚本 | 固定控制版本执行目标提交；P0 迁移及完整双 Worker 发布 |
| P0-5 | 代理/后台自检、Wrangler 模板与生成器、运行绑定透传、OpenNext 外层入口配置 | 实际双版本/原库/资源核验，后台重发布后恢复原任务 |
| P0-6 | 平台手动部署说明、权限单测、D1/Workers 隔离验收；Docker 回归 | 双端闭环，错误和恢复说明可操作 |
| P1-1 | D1 严格只读计划、构建预上传、制品与配置指纹 | 真正 `uploaded` ready，24 小时有效且不切生产 |
| P1-2 | 双 version IDs 激活和保留范围检查 | 维护内不重构建，分别测准备时长和真实维护窗口 |
| P1-3 | 发布共享缓存、按需占用观察、四语和手机交互 | 降低 Workers/GitHub/D1 请求，不倒退第二期入口与通知 |

现有 Docker helper 镜像工作流继续独立；新增 Cloudflare 工作流不是根应用 Release 工作流，不因普通发版自动对某个实例执行安装。代码改动完成后按仓库要求更新 `Unreleased`，设计阶段不写已交付声明。

## 14. 验收矩阵与交付门槛

| 场景 | 必须观察到的证据 | 优先级 |
| --- | --- | --- |
| 未接入的 Cloudflare | 可检查与通知，显示自身手动指引；合法安装请求不可用，无 Docker 模块执行 | P0 |
| console / 员工 / 集成密钥 / 跨站 | 仅 console 同源可发起；内部回调独立签名，不扩大员工与 key 权限 | P0 |
| 跨 isolate 并发、双击与重复 dispatch | 只有一个 runner 领取；原 UUID 返回同任务，不发生两次迁移 | P0 |
| 控制回放与重跑 | 旧签名、错误实例、旧 epoch、错误 run/ref、越阶段动作均拒绝；幂等重试无重复副作用 | P0 |
| 原 D1 控制记录 | 通用配置 API 不可读写内部键；读失败不解锁；主库条件事务证明互斥 | P0 |
| 无迁移 / 有迁移 / 部分失败 | 实际目标文件执行正确；失败保留维护与现场；不隐式换库 | P0 |
| 后台重发布、浏览器断线 | Cookie/登录按现有规则有效，能恢复原 UUID；成功真实版本匹配后自动刷新 | P0 |
| 代理/后台绑定错误、DB 读失败 | 即使平台发布成功或 `/health` 200 也不能报成功 | P0 |
| assets 与实时入口 | 正式资源可加载，外层入口确实在发布产物中，授权 WS 回归正确 | P0 |
| 新旧版本错配、单侧发布/回调故障 | 明确失败或未知、保留占用；不提前关闭维护 | P0 |
| Docker 回归 | PG/MySQL 两条路径保持原 helper 协议与配置，不要求 Actions；原 ready/安装/恢复保护不退化 | P0 |
| 慢构建/上传 | 旧服务能处理隔离模拟业务，维护值和生产 deployment IDs 保持；只有控制元数据写入 | P1 |
| 暂不安装与准备过期/漂移 | 不迁移、不激活、不长期持锁；版本删除、Secret 修订、配置/历史/原部署变化均拒绝旧准备 | P1 |
| D1 计划只读 | 历史表不存在时不会创建，原数据/结构不变；与锁定 Wrangler 顺序一致 | P1 |
| 安装精确激活 | 仅使用两个准备 IDs；安装前制品/工具就绪，维护内无依赖安装或应用构建 | P1 |
| 版本缓存与锁请求量 | 多 isolate 压测外部查询数；普通任务查询不打 Release；未接入无专用空锁轮询 | P1 |

验证顺序：类型检查 → 控制状态/权限与 HMAC 单测 → 本地 workerd/D1 并发和失败测试 → OpenNext 完整构建与产物入口检查 → 独立 Cloudflare 测试实例真实发布 → Docker PG/MySQL 回归。命令至少包含 `npm run typecheck:admin`、相关包单测、`npm run test:deploy`、`npm run build:cf -w @octafuse/admin` 和文档检查；类型检查不能被部署冒烟替代。

Cloudflare 必须用隔离账号或独立双 Worker/D1 验证真实上传、激活、Secrets 保留和迁移，不能以 Node 模拟或 Docker 测试替代。P0、P1 分别记录结果；仅接口通过不宣称双部署已支持。P1 应在近似实例和负载下比较维护开启到恢复确认的耗时，不把页面等待或上传时间算成维护窗口。

## 15. 资料、核验范围与后续入口

本轮重新只读读取以下官方文档；未登录 Cloudflare/GitHub 账号：

- [Workers Versions & Deployments](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/)：代码、assets、绑定属于版本；D1 等存储状态不随版本回退。文档说明可部署版本范围受最近版本数量等限制，不能只依赖 24 小时 TTL。
- [Gradual deployments](https://developers.cloudflare.com/workers/configuration/versions-and-deployments/gradual-deployments/)：`versions upload` 不自动部署，`versions deploy` 创建流量部署；本设计只采用精确版本 `100%`，不做自动灰度。
- [OpenNext Cloudflare CLI](https://opennext.js.org/cloudflare/cli)：`upload` 先准备远程缓存再上传完整应用；保留框架资源及副作用边界。
- [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/)：默认迁移历史表、配置和工具行为；实际计划规则以锁定版本校验。
- [GitHub workflow dispatch](https://docs.github.com/en/rest/actions/workflows#create-a-workflow-dispatch-event)：固定工作流与触发权限；实现不假定调用一定携带 run ID。

本地同时读取 `wrangler@4.156.0` 迁移实现和配置 schema，以及 `@opennextjs/cloudflare@1.20.15` 的上传实现，确认 list 初始化迁移表、`keep_vars` 边界与 OpenNext 上传路径。官方 Wrangler 命令子页访问返回 404，因此未用该子页补充未经验证的命令参数保证。

历史 Docker 隔离模拟已覆盖一次 `2.22.0 → 2.22.1` 的真实容器替换与 Postgres 测试迁移；它不能证明 Cloudflare、D1、MySQL 全流程或 ARM64 已验收。本轮没有执行 Cloudflare 构建、真实发布、迁移、预上传或激活实验。

相关入口：[Docker 滚动更新设计与实现](../../operators/deployment/docker-update.md)、[现有 Cloudflare 部署](../../operators/deployment/cloudflare.md)、[Cloudflare 快速开始](../../operators/deployment/cloudflare-quickstart.md)、[系统配置](../reference/system-config.md)、[管理 API 契约](../api/admin.md)。本设计实施时再同步操作指南与 API 契约，避免把拟建接口写成当前可用接口。

## 16. 本分支实施记录

已实现平台分派、固定 GitHub 工作流、D1 条件事务占用、有界持久任务、run/attempt 与 epoch 领取、签名回调、阶段约束、两阶段准备/安装、双版本预上传与精确激活脚本、D1 只读计划、制品 ID/摘要校验、实际版本及自身原库挑战校验、维护恢复、按平台文案/手动指引、共享版本缓存及按需占用观察。维护弹窗的迁移数量残留已删除。现有 Docker 工具协议不变。

实现直接采用 P1 的完整预上传路径，不另外暴露维护内重新构建的 P0 降级选项；因此 Cloudflare 的 ready 始终表示双 Worker 已上传。控制与任务放在同一有界 JSON 控制记录中，以单次比较并交换保证任务与占用一起提交；维护修改使用同一 D1 batch 条件事务。没有增加业务表或数据库 schema 迁移。

`release/cloudflare-update.json` 默认 `manual/unreviewed`，防止未经发行审查的 SQL 被自动安装。固定部署配置使用字段白名单；额外绑定、自定义 OpenNext 增量缓存和复杂迁移布局目前拒绝自动更新。普通手动实例发布入口增加只读占用检查；直接 Wrangler、Workers Builds 或外部写入者仍需由运维串行管理。

本地后台完整单测通过（1114 项通过，8 项跳过），新增签名/控制测试、部署/计划测试通过；后台、核心和代理类型检查通过。Linux 容器完成完整 OpenNext 构建、后台外层入口 Wrangler dry-run；代理 Worker dry-run 通过。本机 workerd/D1 验证了竞争领取只有一个成功、原库签名自检和维护读取失败拒绝成功。Windows 完整构建曾因符号链接权限停止，已通过 Linux 路径验证。

实际控制脚本另以平台 API 和命令替身串联验证了准备→ready→安装→恢复，以及计划漂移、迁移失败和单侧激活失败；确认安装阶段不重新构建/上传，失败不会自动关闭维护。这是脚本模拟，未执行真实云端命令。Docker 的 7 项 Linux 任务生命周期测试及 16 项工具流程测试通过。文档路径检查通过；完整文档测试仍因本机缺少相邻 `octafuse-website` 仓库而无法通过模型目录生成检查。

尚未执行真实 GitHub Actions 到 Cloudflare 账号的上传、Secrets 保留、制品下载、D1 迁移及激活实验，也未完成真实授权 WebSocket 及带负载的跨版本恢复验收。不可用本地构建/模拟宣称生产发布链路已实测成功。接入与发布适用性操作见 [Cloudflare 软件内更新接入](../../operators/deployment/cloudflare-update.md)。
