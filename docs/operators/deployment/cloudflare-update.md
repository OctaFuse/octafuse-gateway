# Cloudflare 独立 CLI 渐进更新接入

归类：L2。适用于同套“代理 Worker＋管理后台 Worker＋原 D1”。设计契约见[完整设计](../../developers/architecture/cloudflare-gradual-update-design.md)，实现及验证状态见[开发文档](../../developers/architecture/cloudflare-gradual-update-development.md)。Docker 继续使用[Swarm 更新工具](./docker-update.md)，不需要本页配置。

**当前为本地实现候选，尚未通过真实 Cloudflare 账号验收。** 本地控制、执行器模拟及 workerd/D1 测试不等于真实切流、Tail 完整性、Secret 保留或线上 D1 迁移已经验证。接入前须在独立测试套完成验证报告；缺报告禁止进入可安装状态。仓库发布声明默认仍是 `manual/unreviewed`。

## 1. 执行流程

仍从侧栏版本更新（Version updates）进入。登录自动检查只通知，不发布。用户准备后，独立 CLI 领取任务，固定官方源码提交，构建、归档不可变资源并上传两个确切 Version ID，**不改流量、不运行迁移**。准备完成为 `ready`，24 小时有效，可暂不安装（Not now）。

明确确认安装（Confirm installation）和备份后，CLI 重查原配置、部署、迁移计划及版本窗口；无 SQL 跳过，有 SQL 逐文件执行已验证的兼容迁移。代理按 `0% → 10% → 50% → 100%` 推进，再更新后台；每档通过观测门槛才推进。最终核验双端、原 D1 与资源，原子写终局并解锁。正常不启维护，不强刷页面，用户保存编辑后刷新。

切流由 Cloudflare 执行，CLI 决定何时提升比例。旧调用继续原代码，不搬迁连接；平台管理运行资源和历史版本，不新增停止或删除 Worker 的命令。HTTP 响应结束／断连后的 `waitUntil` 最多延长30秒，不能解释为旧 Worker 30秒后关闭。

## 2. 首次接入基线

1. 单独部署本版兼容基线：两个 Worker 绑定同一个原 D1、`VERSION_METADATA`；后台使用 `worker.ts` 外层。先核实 V1 遗留占用已结束，不能删除未知状态。
2. 创建本套私有 R2 桶，后台绑定 `UPDATE_STATIC_ARCHIVE`，并使 `/_next/static/*` 先进入 Worker。`gen:wrangler` 可通过非 Secret 变量 `OCTAFUSE_UPDATE_STATIC_BUCKET` 生成这两项。不能仅加入桶而不归档基线资源。
3. 用本次**相同构建产物**的 `.open-next/assets/_next/static/` 初始化不可变归档，保存 `{files:[{key,sha256}]}` 清单到受保护文件。初始化由运维完成；CLI 准备只允许已领取任务上传新资源，不提供任意 R2 文件管理器。新旧同路径内容不同直接拒绝。
4. 原 D1 应明确保存 `MAINTENANCE_MODE.enabled=false`。渐进更新不接管人工维护。
5. 准备常开 Node.js 24 运维机，固定本仓工具版本及依赖。关闭本套 Workers Builds 自动生产部署，避免与 CLI 竞争。不同套使用独立 D1、桶、目录、实例与资源映射。

后台普通变量：

```dotenv
OCTAFUSE_UPDATE_PROVIDER=cloudflare
OCTAFUSE_UPDATE_ENABLED=true
OCTAFUSE_UPDATE_STRATEGY=workers-gradual
OCTAFUSE_UPDATE_CONTROL_PROTOCOL=2
OCTAFUSE_UPDATE_INSTANCE=gateway-production
OCTAFUSE_UPDATE_EXECUTOR_ID=gateway-production-cli
OCTAFUSE_UPDATE_CONFIG_REVISION=1
OCTAFUSE_BUILD_COMMIT=<BASELINE_SOURCE_COMMIT>
OCTAFUSE_UPDATE_STATIC_BUCKET=gateway-production-static
```

代理设置同套 `OCTAFUSE_UPDATE_INSTANCE`、`OCTAFUSE_UPDATE_STRATEGY` 与实际 `OCTAFUSE_BUILD_COMMIT`。`OCTAFUSE_UPDATE_STATIC_BUCKET` 是配置生成输入，不是 Secret，也不代替 R2 绑定。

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

S0 要求无 SQL、运行／数据契约不变，并比较原确切源码与目标源码的核心、代理、后台 API／会话路径；首次未知旧执行证据保守保留，不自动退休。S1 另要求 `cloudflare-migration-validation.json`、运维接受的摘要、原库规模／负载预算、能力指纹和有限生命周期验证。存在 `unknown-legacy` 时拒绝 S1。**本轮未完成可信退休流程，首次有迁移接入仍是未交付边界，不能通过删除内部键处理。**

## 4. 执行命令

从固定工具仓根目录执行：

```bash
npm run update:cloudflare -- agent --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- prepare <UPDATE_UUID> --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- install <UPDATE_UUID> --config /etc/octafuse-update/instance.json
npm run update:cloudflare -- inspect <UPDATE_UUID> --config /etc/octafuse-update/instance.json
```

`prepare/install` 必须领取前端已登记的匹配任务，不能通过 CLI 参数指定其他账号、版本或命令。重启不会重跑已领取任务。`inspect` 只读平台和控制记录，写本地报告，不切流、不改变占用。未领取 queued 可在前端取消；与领取发生竞争时只有一个 CAS 成功。

## 5. 暂停与恢复

- 原常驻执行器还活着：失败后生成带 `same-execution` 的报告。后台授权观察／续跑后，由原进程领取授权；观察不开放切流，仍需再次明确续跑授权。
- 换执行器：停止旧进程或撤销其平台权限，执行新 CLI `inspect`，逐项核实 `reconciliations` 中未知操作，不能以“查询没找到”推断未执行。将实际部署、迁移历史及证据摘要随报告提交后台“授权恢复”。授权绑定新执行身份、原任务、修订及报告摘要，十分钟有效。

```bash
npm run update:cloudflare -- recover <UPDATE_UUID> --action resume --authorization <AUTHORIZATION_UUID> --report /var/lib/octafuse-update/recovery-report.json --config /etc/octafuse-update/instance.json
```

支持 `observe`、`resume`、`rollback`、`finalize`。续跑不重新上传、不重复已确认迁移；回撤先后台再代理，只切代码不逆向 SQL；终止只对已核实单版本布局解锁，并记为中止／外部修复，不冒充新版安装成功。报告、制品或状态缺失时保持占用。

低流量豁免只对当前档自然样本不足有效；采集故障、探针失败和未知结算不能豁免。100%无旧流量时使用封存旧基线；过期则按准备时固定绝对 SLO 重新核验，不重新引入旧版流量。

## 6. 证据与容量

控制记录复用原 D1 `system_config` 的受保护 V2 键，心跳单独写；跨任务可能活跃版本集合与任务在同一 CAS 内提交。普通配置列表在 SQL 层排除内部记录，不新增控制表。

单任务预留48KiB，最多8笔；控制主体保留终局空间。达到容量时先将**已结束且无未知操作**的原任务归档：

```bash
npm run update:cloudflare -- archive <UPDATE_UUID> --config /etc/octafuse-update/instance.json
```

CLI 先保存完整控制证据，再按摘要条件移除该已解决任务；保留本地准备包、R2、跨任务兼容目录。不自动删除旧 Worker、旧资源或未决现场。每套独立更新，用户负责手动更新所有独立套，不保证跨套版本一致。
