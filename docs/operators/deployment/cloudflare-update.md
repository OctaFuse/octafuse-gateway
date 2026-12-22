# Cloudflare 更新：实现与操作手册

归类：L1/L2。本文统一说明 Cloudflare 首次部署、在线／停机更新、发布元数据、独立 CLI、恢复和清理。适用于同套“代理 Worker＋管理后台 Worker＋原 D1”；每套始终共用一个数据库，不搬库、不双写。Docker 软件内更新不在本期交付范围，普通部署见 [Docker 指南](./docker.md)。

**当前为本地实现候选，尚未通过真实 Cloudflare 账号验收。** 接入前须在独立测试套验证流量传播、Tail 完整性、Secret 保留及线上 D1 迁移，取得对应报告。仓库的版本目录声明初始为空，安装许可由每版固定制品描述提供。

启用 `counter-v1` 或原 D1 已登记生命周期基线后，普通 `deploy:cloudflare` 在迁移／部署前拒绝执行，后续发布须走独立更新 CLI；不通过重复首次初始化登记新版本。直接 Wrangler 仍仅作为经人工核实的修复工具，不提供自动登记保证。兼容迁移后，任务目录中的 `migrated-snapshot.json` 与已确认操作绑定，恢复时必须保留；缺失或篡改则停止，不重新采集当前配置冒充基线。

## 1. 执行流程

仍从侧栏版本更新（Version updates）进入。登录自动检查只通知，不发布。用户准备后，独立 CLI 领取任务，固定官方源码提交，构建、归档不可变资源并上传两个确切 Version ID，**不改流量、不运行迁移**。准备完成为 `ready`，24 小时有效，可暂不安装（Not now）。

明确确认安装（Confirm installation）和备份后，CLI 重查原配置、部署、迁移计划及版本窗口。有待执行 SQL 时逐文件执行已验证的迁移。代理按 `0% → 10% → 50% → 100%` 推进，再更新后台，每档须通过观测。最终核验双端、原 D1 与资源，原子写终局并解锁。安装前保存编辑，成功且公开入口核验后自动刷新。

更新只到网站目录最新版。后台与 CLI 查询用户当前版之后的完整区间，含一条停机记录则整次停机。准备、安装前使用 `fresh=1` 核对最新目录与固定制品；受理后固定原任务，不追逐后来发布的版本。源码提交用于构建并校验 SQL。自定义目录源时，后台 Worker 变量和 CLI 环境均配置同一 `OCTAFUSE_UPDATE_CATALOG_ORIGIN`，必须是固定 HTTPS 源。

停机要求另行确认中断影响和失败需人工处理。可信计数基线关闭准入后等待旧请求／长连接／后台结算全部归零，原库逐份SQL，再将代理、后台直接发布到准备版本100%；保护内完成签名业务／记账验证后原子开放。失败保留保护和占用，没有自动停机回退或恢复。

切流由 Cloudflare 执行，CLI 决定何时提升比例。旧调用继续原代码，不搬迁连接；平台管理运行资源和历史版本，不新增停止或删除 Worker 的命令。HTTP 响应结束／断连后的 `waitUntil` 最多延长30秒，不能解释为旧 Worker 30秒后关闭。

## 2. 首次接入基线

空环境按首次部署流程创建原 D1，执行完整迁移并部署两个 Worker。普通、未启用计数协议的新套可在对应干净提交执行 `npm run deploy:cloudflare -- <instance> --migrate --from-update-catalog`，额外核对官网最新版。此参数不会初始化计数协议，也不能绕过普通部署保护。参见[首次部署流程](./cloudflare-quickstart.md)。

**接入顺序：先部署普通基线并确认能登录 → 归档同一构建的静态资源 → 保存明确关闭的维护状态 → 再启用 R2 接管与渐进更新。** 空 R2 桶不能先接管 `/_next/static/*`，否则当前页面的 JS 会404；不要把“桶已创建”当作“资源基线完成”。

1. 单独部署本版兼容基线：两个 Worker 绑定同一个原 D1、`VERSION_METADATA`；后台使用 `worker.ts` 外层。先核实 V1 遗留占用已结束，不能删除未知状态。
2. 创建本套私有 R2 桶，后台绑定 `UPDATE_STATIC_ARCHIVE`，并使 `/_next/static/*` 先进入 Worker。`gen:wrangler` 可通过非 Secret 变量 `OCTAFUSE_UPDATE_STATIC_BUCKET` 生成这两项。不能仅加入桶而不归档基线资源。
3. 用本次**相同构建产物**的 `.open-next/assets/_next/static/` 初始化不可变归档，保存 `{files:[{key,sha256}]}` 清单到受保护文件。初始化由运维完成；CLI 准备只允许已领取任务上传新资源，不提供任意 R2 文件管理器。新旧同路径内容不同直接拒绝。
4. 原 D1 应明确保存 `MAINTENANCE_MODE.enabled=false`。渐进更新不接管人工维护。
5. 准备常开 Node.js 24 运维机，固定本仓工具版本及依赖。关闭本套 Workers Builds 自动生产部署，避免与 CLI 竞争。不同套使用独立 D1、桶、目录、实例与资源映射。

已有业务、部分 Worker 或部分迁移不能当成空环境；先核对资源归属和原库历史，不自动清库重装。`initialize-business` 只核验并登记，不创建资源、不执行迁移、不部署 Worker。首次资源创建及普通部署步骤见[首次部署指南](./cloudflare-quickstart.md)。

后台普通变量：

```dotenv
OCTAFUSE_UPDATE_PROVIDER=cloudflare
OCTAFUSE_UPDATE_ENABLED=true
OCTAFUSE_UPDATE_STRATEGY=workers-gradual
OCTAFUSE_UPDATE_CONTROL_PROTOCOL=2
OCTAFUSE_UPDATE_BUSINESS_PROTOCOL=counter-v1
OCTAFUSE_UPDATE_INSTANCE=gateway-production
OCTAFUSE_UPDATE_EXECUTOR_ID=gateway-production-cli
OCTAFUSE_UPDATE_CONFIG_REVISION=1
OCTAFUSE_BUILD_COMMIT=<BASELINE_SOURCE_COMMIT>
OCTAFUSE_UPDATE_STATIC_BUCKET=gateway-production-static
```

代理设置同套 `OCTAFUSE_UPDATE_INSTANCE`、`OCTAFUSE_UPDATE_STRATEGY`、`OCTAFUSE_UPDATE_BUSINESS_PROTOCOL` 与实际 `OCTAFUSE_BUILD_COMMIT`。`OCTAFUSE_UPDATE_STATIC_BUCKET` 是配置生成输入，不是 Secret，也不代替 R2 绑定。

**计数基线只在尚未交付业务的新套初始化。** 两个 Worker 启用 `counter-v1` 后，基线不存在时拒绝业务。由于普通 `deploy:cloudflare` 明确拒绝该配置，受信初装由运维核实空环境、加载本套变量后，分步执行完整迁移和 `deploy:proxy`／`deploy:admin`，配置绑定、归档和密钥；禁止把低层命令当作已登记实例的日常更新入口。就绪后运行下文 `initialize-business --first-deployment`，核实同一提交和两端单版本后登记，再交付业务。重复运行不会清零活动计数。既有历史部署没有该保护时仍拒绝自动 S1／停机，不能冒充首次部署或删除 `unknown-legacy`。本期没有把这些首次资源创建步骤自动化为一个命令。

共享计数只保存每个允许Version的活动数／配置保存数。每个普通请求额外两次原D1小记录写入，须测试峰值争用及延迟；异常中断可能保留计数并阻断更新，禁止定时清零。15分钟未排空就停止并人工检查，不强制杀掉长连接。未启用该能力的普通初装保持原行为。

| 存放位置 | Secret／凭据 | 用途 |
| --- | --- | --- |
| 后台 Worker 和 CLI | `OCTAFUSE_UPDATE_CONTROL_SECRET`／`control` | 独立的至少32字符随机签名密钥 |
| 代理 Worker 和 CLI | `OCTAFUSE_UPDATE_PROBE_SECRET`／`probe` | 另一独立只读自检签名密钥 |
| 仅 CLI | `token` | 固定账号 Worker版本／部署、D1、Tail及域名／路由读取权限；不交给浏览器或构建子进程 |
| 仅 CLI | `smokeKey` | 专用非收费 embeddings 测试 Key，配合隔离非收费上游／模型 |
| 仅 CLI | `adminProbeKey` | 仅 `config.read` 的具名后台探测密钥，不能发起更新 |

不需要 GitHub Token、Environment、workflow、run 或 artifact。GitHub 仅提供官方版本／源码。原运行 Secret 不轮换，CLI 不把 Secret 写入配置、任务或构建产物。

## 3. 固定 CLI 配置

Linux 配置文件示意；路径均为运维机上的固定绝对路径，不入仓库：

```json
{
  "protocol": 2,
  "businessProtocol": "counter-v1",
  "instance": "gateway-production",
  "executorId": "gateway-production-cli",
  "revision": "1",
  "accountId": "<CLOUDFLARE_ACCOUNT_ID>",
  "d1Id": "<D1_DATABASE_ID>",
  "d1Name": "gateway-production",
  "proxyWorker": "gateway-production-proxy",
  "adminWorker": "gateway-production-admin",
  "proxyUrl": "https://gateway.example.com",
  "adminUrl": "https://gateway-admin.example.com",
  "archiveBucket": "gateway-production-static",
  "routeZoneIds": [],
  "stateDir": "/var/lib/octafuse-update/gateway-production",
  "secretsFile": "/etc/octafuse-update/gateway-production.secrets.json",
  "npmCli": "/usr/local/lib/node_modules/npm/bin/npm-cli.js",
  "baselineResourcesFile": "/etc/octafuse-update/gateway-production-assets.json",
  "nonBillableProbeConfirmed": true,
  "smokeModel": "update-test-embedding",
  "cohorts": {
    "proxy": "/v1/embeddings",
    "admin": "/api/admin/config"
  },
  "slo": {
    "maxProbeMs": 10000,
    "maxNaturalP95Ms": 10000,
    "maxErrorRate": 0.02
  },
  "validation": {
    "observationReportFile": "/etc/octafuse-update/observation-validation.json",
    "observationReportHash": "<SHA256_OF_CANONICAL_REPORT_JSON>"
  }
}
```

`routeZoneIds=[]` 仅适用于已审查的无 Zone 路由套；使用 Zone 路由时列出全部相关 Zone，CLI 同时核对自定义域名与路由，不能遗漏。当前配置快照最多每类1000条／2MB，超过上限拒绝。本期只支持原 D1、静态资源、版本元数据、普通变量／Secret 和该归档 R2；其他绑定须单独评审。

Secrets 文件形状为 `{ "token":"<CLOUDFLARE_API_TOKEN>", "control":"<CONTROL_SECRET>", "probe":"<PROBE_SECRET>", "smokeKey":"<SMOKE_KEY>", "adminProbeKey":"<ADMIN_PROBE_KEY>" }`。Linux 文件权限 `0600`，状态目录 `0700`；不要提交这些文件。Windows 要由运维配置等价 ACL，模式位检查不能替代 Windows ACL。

报告摘要不是“手填 true 便通过”的平台证明。`observationReportFile` 必须由真实测试产生并人工审阅，覆盖固定账号、D1、两个 Worker、版本归属、完整性、探针记账、后台授权读接口及有效期。Tail 没有版本或时长、采样、断流、归属不明时停止；当前适配器不对缺少字段补零。若实际账号无法提供完整、可归属的观测来源，尚不具备交付条件，应先补观测适配与真实验证，不能伪造报告放行。

启用 `counter-v1` 时，同一受信报告还必须具有真实账号验证的 `businessProtocol`、`sharedCounterAtomic`、`streamAndSettlement`、`webSocketLifecycle`、`lateVersionFencing`、`peakLoadVerified`。停机不依赖Tail判闲，仍要求这些生命周期及峰值证据；没有验证报告不能因为打开配置就安装。

S0要求无SQL及运行／数据契约不变。S1另要求 `cloudflare-migration-validation.json`、运维接受的摘要、规模／负载、能力指纹及控制面兼容验证；可信初装可建立首次S1基线，`unknown-legacy` 仍拒绝S1。

停机发布须明确审查 `offlineUpdateAllowed:true`／`businessProtocol:counter-v1`，或者使用 `S2-offline-d1` 声明。迁移报告可包含最多32项 `reports`，以待执行SQL集摘要和模式唯一匹配，完整文件摘要同时受发布声明和受信CLI配置固定。停机报告包含同账号／同D1、数据检查、历史原子性、控制面兼容、规模及有效期；最多48份SQL，在线最多16份。报告不匹配就拒绝，不能手填成功放行。生命周期核心源码变化时须同步审查、升级受信CLI。

## 4. 执行命令

从固定工具仓根目录执行：

```bash
npm run update:cloudflare -- initialize-business --first-deployment --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- agent --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- prepare <UPDATE_UUID> --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- install <UPDATE_UUID> --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- inspect <UPDATE_UUID> --config /etc/octafuse-update/instance.json
```

`prepare/install` 必须领取前端已登记的匹配任务，不能通过 CLI 参数指定其他账号、版本或命令。重启不会重跑已领取任务。`inspect` 只读平台和控制记录，写本地报告，不切流、不改变占用。未领取 queued 可在前端取消；与领取发生竞争时只有一个 CAS 成功。

## 5. 暂停与恢复

本节仅适用于在线任务。停机失败没有自动续跑／回退／收尾入口，在线恢复命令明确拒绝；通过CLI只读检查原任务和平台状态，由运维人工处理，不能删除控制记录或关闭保护掩盖未完成SQL。

- 原常驻执行器还活着：失败后生成带 `same-execution` 的报告。后台授权观察／续跑后，由原进程领取授权；观察不开放切流，仍需再次明确续跑授权。
- 换执行器：停止旧进程或撤销其平台权限，执行新 CLI `inspect`，逐项核实 `reconciliations` 中未知操作，不能以“查询没找到”推断未执行。将实际部署、迁移历史及证据摘要随报告提交后台“授权恢复”。授权绑定新执行身份、原任务、修订及报告摘要，十分钟有效。

```bash
npm run update:cloudflare -- recover <UPDATE_UUID> --action resume --authorization <AUTHORIZATION_UUID> --report /var/lib/octafuse-update/recovery-report.json --config /etc/octafuse-update/instance.json
```

支持 `observe`、`resume`、`rollback`、`finalize`。续跑不重新上传、不重复已确认迁移；回撤先后台再代理，只切代码不逆向 SQL；终止只对已核实单版本布局解锁，并记为中止／外部修复，不冒充新版安装成功。报告、制品或状态缺失时保持占用。

低流量豁免只对当前档自然样本不足有效；采集故障、探针失败和未知结算不能豁免。100%无旧流量时使用封存旧基线；过期则按准备时固定绝对 SLO 重新核验，不重新引入旧版流量。

## 6. 证据与容量

控制记录复用原 D1 `system_config` 的受保护 V2 键，心跳单独写；跨任务可能活跃版本集合与任务在同一 CAS 内提交。普通配置列表在 SQL 层排除内部记录，不新增控制表。

单任务预留64KiB，最多16笔；主体上限192KiB，兼容记录另限64条／32KiB。每任务最多192条回执、64项操作，常规新操作前保留32条回执、4项操作和16KiB，用于确认、暂停、在线回退及收尾；安装受理前一次核算双Worker兼容记录空间。

成功时同一次控制提交自动清操作明细、保留最小结果和末条防重回执并解锁。容量不足先精简安全成功历史，必要时删除多余成功摘要，保留最近成功及当前查询结果。活动、失败、未知、有效准备及兼容证据不自动删除；仍不足就在新副作用前拒绝，不能靠反复提高上限放行。必须人工归档时，仅限**已结束且无未知操作**的原任务：

```bash
npm run update:cloudflare -- archive <UPDATE_UUID> --config /etc/octafuse-update/instance.json
```

CLI 先保存完整控制证据，再按摘要条件移除该已解决任务；保留本地准备包、R2、跨任务兼容目录。不自动删除旧 Worker、旧资源或未决现场。每套独立更新，用户负责手动更新所有独立套，不保证跨套版本一致。

## 7. 版本文件、官网同步与模式判断

### 7.1 固定仓库来源

Gateway 没有官方运行服务作为更新源。开发者维护仓库文件，`octafuse-website` 抓取并保存全量目录，用户 Gateway 只向官网读取升级区间和目标制品描述。

| 内容 | Gateway 仓库路径 |
| --- | --- |
| Cloudflare 完整发布记录 | `release/cloudflare-update.json` |
| 每个版本的固定制品描述 | `release/artifacts/cloudflare/v主.次.修订.json` |
| 官网同步所需的 Docker 占位记录 | `release/docker-update.json`，本期保持空记录 |

website 的 `.github/workflows/sync-updates.yml` **永久检出 Gateway `develop`**，每轮固定一个完整 SHA，同时读取两平台的 `release/` 文件。每六小时 `17 */6 * * *` 或手动触发，同步校验通过后生成 website 同步 PR；合并及发布后官网目录才生效。website 自身的工作流运行及合并目标仍为该仓库 `main`。这是元数据同步流程，不执行用户的 SQL 或 Worker 更新。

官网 `fresh=1` 也查询 Gateway `develop`，再固定 SHA 读取文件；发现官网落后、历史改变、文件缺失或不完整时拒绝安装，保留原目录，不以旧缓存证明最新。无需部署 Gateway 更新源接口。

**源码提交 S 和目录提交 M 分开。** `sourceCommit=S` 指向经过审查的代码、版本文件和 SQL；后续提交 M 可以加入包含 S 的制品描述。两者不要求相等；S 中的累计记录须与该版本目录前缀一致，用户执行器按 S 核验源码。描述公布后正文不可修改，官网保存原始 UTF-8 字节及其摘要。

### 7.2 累计记录格式

```json
{
  "releaseSchema": 1,
  "releases": [
    { "to": "v2.22.0", "mode": "online", "description": "" },
    { "to": "v2.22.1", "mode": "offline", "description": "数据库不兼容变更，更新期间暂停业务；失败需人工处理。" },
    { "to": "v2.22.2", "mode": "online", "description": "兼容修复。" }
  ]
}
```

以上仅为格式示例。第一条是支持基线；其后每条的前驱隐含为上一条，不写 `from`、`baseVersion` 或 `targetVersion`。顶层固定为 `releaseSchema/releases`，记录固定为 `to/mode/description`；说明可为空。版本须为严格递增且唯一的 `v主.次.修订`，历史只追加、不删改。SQL、报告和制品细节不塞入累计记录。包括基线在内，每版须提供同名制品描述；当前仓库两平台记录为空，尚不能据此安装真实新版本。

程序从官网 `GET /api/updates/v1/cloudflare?current=v当前版` 获取“当前版之后到最新版”的全部记录，用 `X-Update-Latest`、`X-Update-After`、`ETag` 和固定描述摘要核验区间。无当前版本时 `/latest` 只返回最新记录。准备及安装前加 `fresh=1`，下载目标描述后固定 `sourceCommit`；查询不依赖 GitHub Release 标签。

**区间任一条 `offline` → 整次停机；全部 `online` → 在线预检。** 当前版之前的停机记录不影响判断。未知起点、缺失记录、冲突或制品身份不符则拒绝，不能根据版本号大小、SQL 关键词或“最新一条在线”推断。示例中 `v2.22.0 → v2.22.2` 停机，`v2.22.1 → v2.22.2` 在线。

元数据响应／制品正文各限 1 MiB，最多 2048 条记录；单条说明最多 4000 字符／16 KiB。超限拒绝，不静默截断历史。公开目录支持情况须在接近预算前审查，不能靠删除历史制造可跨版本升级的假象。

### 7.3 制品许可与开发者发版

`mode` 由开发者审查后声明，系统计算累计模式；制品中的 `updateProfile` 和报告决定是否有资格执行，不替代模式判定。

| `updateProfile` | 用途及必要条件 |
| --- | --- |
| `S0-code-only` | 无待执行 SQL；数据及运行契约不变，显式声明 `noDataContractChange`、`unchangedRuntimeContracts` |
| `S1-bounded-d1` | 已验证的兼容迁移；`d1Compatibility=backward-compatible`、迁移报告摘要及可信 `counter-v1` 基线 |
| `S2-offline-d1` | 经审查的停机变更；可信生命周期基线、停机迁移报告，失败人工处理 |

同一目标兼顾在线和停机起点时，用 S0／S1 并显式设置 `offlineUpdateAllowed:true`，仍按用户起点累计计算。描述至少固定 `platform=cloudflare`、`version`、完整 `sourceCommit`、`automaticUpdate`、`controlProtocol=2`、`order=[proxy,admin]`、SQL 文件名及摘要，并携带对应兼容／回退声明和报告。完整门禁以 [`validateReleaseManifest`](../../../scripts/update/cloudflare/protocol.mjs) 为准；不使用示例空值或虚构报告放行。

开发者每次发版按以下顺序执行：

1. 审查当前旧版与最终新版的数据库、数据语义、API、会话、旧页面、队列格式及双 Worker 混合组合；验证 DDL／回填的阻塞和资源预算。无 SQL、没删字段都不能单独证明兼容。
2. 更新各包版本号，在累计文件追加本段 `to/mode/description`；保留历史记录和已发布 SQL。若旧执行必须结束后才能改库则声明停机，优先用“扩展→过渡→清理”减少停机。
3. 验证支持起点的未应用 SQL 可逐份执行，然后直接运行最新版 Worker；回填不得依赖中间版服务。相邻兼容不能替代跨版本兼容验证。
4. 固定源码提交 S，核对包版本、SQL 清单和报告，创建 `release/artifacts/cloudflare/<version>.json`。审查通过才设 `automaticUpdate:allowed`，它不会替用户确认安装。
5. 把完整记录和描述送入 Gateway `develop`；website 同步、审核并发布后，检查官网最新版本、升级区间、模式和制品正文摘要。检查更新不自动下载或安装。
6. 在独立 Cloudflare 测试套验证首次接入、在线／停机、跨版本和失败保护，发布说明写明停机影响及人工处理要求后再交付。

## 8. 实现结构与必须保持的边界

| 代码位置 | 职责 |
| --- | --- |
| `packages/admin/components/layout/` 的版本菜单、更新提示及进度组件 | 检查、准备、单独安装确认、关闭后恢复进度、公开入口核验后自动刷新 |
| `packages/admin/lib/updates/` | 官网查询与缓存、任务互斥、控制签名、持久意图／回执、容量预留、资源归档及恢复授权 |
| `packages/core/src/lib/update-metadata.ts` | 精简发布记录、官网区间及制品摘要校验 |
| `packages/core/src/lib/update-business.ts` | 原 D1 生命周期计数、配置冻结、停机拒新及目标版本开放许可 |
| `scripts/update/cloudflare/` | 固定资源配置、源码构建、逐份 SQL、双端发布、观测及受控在线恢复 |
| `scripts/deploy/cloudflare-update-guard.mjs` | 普通首次迁移放行；已有占用或生命周期基线时阻止普通重部署 |

每次外部变更先持久记录意图，再执行一次，确认结果后保存回执。回复丢失视为结果未知，先查平台及原证据，不盲目重发。任务、部署资源、制品、配置和迁移计划都绑定指纹，不能把本次迁移后的正常配置变化当作外部漂移；在线迁移后的基线持久保存在原任务 `migrated-snapshot.json`，恢复时核验其来源和摘要。

Cloudflare 负责新请求按版本比例路由及运行资源管理；项目负责兼容、授权、SQL、双端协调、自然业务观测、结算和失败保护。请求活动数覆盖响应、流／WebSocket 及 `waitUntil` 结算；日志安静、固定等待、发布到 100% 均不能证明旧执行结束。排空超时保持保护和占用，不能强制清零后改库。

本期不做：停机失败续跑／自动回退／数据库恢复，任意历史目标安装，双库迁移，跨独立套协调，以及自动删除旧 Worker／R2 资源／兼容结构。旧代码流量回退必须在新数据库上安全，不能以“已备份”为由自动回滚原库。控制协议、更新键和必要控制接口须在整个跨度内保持可用。

## 9. 验证结果与上线前待办

本地已使用真实 OpenNext 后台构建产物、代理 Worker、workerd、D1 和 R2，通过 Computer Use 完成登录、准备、暂不安装、安装确认及成功后自动刷新。

| 场景 | 已验证结果 |
| --- | --- |
| 首次部署 | 空 D1 执行 41 份迁移，登记基线后登录、版本查询及代理业务正常 |
| 在线更新 | 双 Worker 各按 0／10／50／100 发布，六个非零档位各观察至少 120 秒；2377 次持续业务采样全为 200，旧 SSE 收到 `[DONE]` |
| 停机更新 | 旧活动数为 1 时尚未执行迁移；SSE 与结算结束后改库、双端发布、恢复业务；期间新业务按预期 503 |
| 跨版本 | `v2.22.0 → v2.22.3` 累计判断停机，两份 SQL 顺序执行，直接部署最新版本 |
| 共用边界 | 关闭窗口／页面不取消任务，重新登录恢复进度；在线仍可浏览请求日志；成功解锁、用户扣费与请求日志一致 |

浏览器测试使用隔离的 Git／GitHub、模型上游及 Cloudflare 发布 API 适配器，版本身份由同一源码构建注入；首次部署按钮只是本地 CLI 初始化适配入口。**上述结果不代表真实云端资源创建、GitHub Actions、边缘传播、Tail 完整性或生产负载已验收。** 正式回归保留在代码测试中，不提交本机脚本、日志、账号配置和测试数据库。

上线前仍需：提供真实基线和目标记录及制品；在测试账号验证权限与资源归属、Secrets 保留、D1 迁移阻塞和峰值计数争用、SSE／WS 生命周期、双端半程失败及观测完整性；形成受信报告。当前空目录或报告缺失应拒绝更新，不能改门禁冒充通过。

提交前在仓库根执行 `npm run typecheck`、`npm run test:deploy`、`npm run test:updates`，后台相关单测见 `packages/admin/AGENTS.md`。完整本地更新与迁移回归分别在 `scripts/update/cloudflare/local-full-flow.test.mjs`、`local-migrations.test.mjs`，不访问真实部署。长窗口在线用例默认跳过，需要时设置 `OCTAFUSE_LOCAL_UPDATE_FULL_OBSERVATION=1` 再运行更新回归；本节在线浏览器实测已保留完整观察窗口。
