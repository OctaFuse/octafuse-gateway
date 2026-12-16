# Cloudflare 软件内更新接入

用于“代理 Worker + 管理后台 Worker + 原 D1”的已有实例。Docker 使用[Docker 接入指南](./docker-update.md)，不需要本页工作流或凭据。设计见[第三期方案](../../developers/architecture/cloudflare-in-app-update-design.md)。

代码包含准备、上传和安装激活两阶段。真实账号中的上传、激活、Secret 保留及迁移，必须先在独立双 Worker/D1 实例验收。安装不自动备份或回滚，不保证旧流式连接无损。

## 首次接入

1. 按[手动部署流程](./cloudflare-quickstart.md)先部署支持控制协议 `1` 的代理和后台。两者绑定同一个原 D1，并配置 `VERSION_METADATA`。后台使用 `worker.ts` 外层实时入口。
2. 在用户控制的 fork 或部署仓库保留 `.github/workflows/octafuse-cloudflare-update.yml` 和 `scripts/update/cloudflare/`。使用受保护控制分支，记录其完整提交 SHA。
3. 建立与实例标识同名的 GitHub Environment，例如 `production`，按下面说明保存固定配置及凭据。
4. 在后台维护设置保存明确的维护状态，确保原 D1 有 `MAINTENANCE_MODE`。原本处于人工维护时保留该状态，安装需确认接管。
5. 关闭或串行化同实例 Workers Builds 生产自动发布。手工发布也需先检查更新占用，不能与软件内更新同时执行。

### Secrets

| 位置 | Secret | 用途 |
| --- | --- | --- |
| 后台 Worker | `OCTAFUSE_UPDATE_GITHUB_TOKEN` | 限定部署仓库的 Actions 触发、工作流及运行查询权限 |
| 后台 Worker 与 Actions Environment | `OCTAFUSE_UPDATE_CONTROL_SECRET` | 同一至少 32 字符随机值，授权执行回调和后台自身读库检查 |
| 代理 Worker 与 Actions Environment | `OCTAFUSE_UPDATE_PROBE_SECRET` | 另一至少 32 字符随机值，只用于代理固定只读检查 |
| Actions Environment | `CLOUDFLARE_API_TOKEN` | Workers 设置读取、版本上传/激活与 D1 迁移所需权限，按平台可用粒度限制范围 |
| Actions Environment | `CLOUDFLARE_ACCOUNT_ID` | 本实例固定账号 ID |

不向工作流提供管理员登录密码，不在更新中轮换原业务 Secrets。Secret 不进入 Git、D1 控制记录或产物。GitHub 内置 `GITHUB_TOKEN` 用于读取本仓库准备产物，不能替代 Worker 触发凭据。

### Worker 运行变量

下列变量需要出现在后台运行环境；生成器按白名单传递，不把构建变量自动当作运行绑定。Secret 单独保存于平台 Secrets。

```dotenv
OCTAFUSE_UPDATE_PROVIDER=cloudflare
OCTAFUSE_UPDATE_ENABLED=true
OCTAFUSE_UPDATE_INSTANCE=production
OCTAFUSE_UPDATE_REPOSITORY=example-org/gateway-deploy
OCTAFUSE_UPDATE_WORKFLOW_REF=main
OCTAFUSE_UPDATE_WORKFLOW_SHA=<CONTROL_COMMIT_SHA>
OCTAFUSE_UPDATE_CONFIG_REVISION=1
```

代理也设置相同的 `OCTAFUSE_UPDATE_INSTANCE`。两个应用都需要构建时注入真实 `OCTAFUSE_BUILD_COMMIT`。控制 SHA 必须匹配工作流实际执行提交，不一致会拒绝领取任务。

### Actions Environment 变量

保存 `OCTAFUSE_UPDATE_CONFIG_REVISION=1` 和 JSON 变量 `OCTAFUSE_DEPLOYMENT_CONFIG`：

```json
{
  "instance": "production",
  "revision": "1",
  "accountId": "<CLOUDFLARE_ACCOUNT_ID>",
  "d1Id": "<D1_DATABASE_ID>",
  "d1Name": "gateway-production",
  "proxyWorker": "gateway-production-proxy",
  "adminWorker": "gateway-production-admin",
  "proxyUrl": "https://gateway.example.com",
  "adminUrl": "https://gateway-admin.example.com",
  "proxyConfig": {},
  "adminConfig": {}
}
```

URL 是无路径、无查询串的正式 HTTPS 入口。`proxyConfig/adminConfig` 保存实例的兼容日期、标记、路由等 Wrangler 配置，不能指定构建命令或入口。资源、Secrets 或配置变化后增加修订号并重新准备。

首版支持原 D1、静态资源、版本元数据、普通变量和 Secrets。发现额外数据库、其他绑定或启用自定义 OpenNext 增量缓存时，拒绝自动更新并使用手动流程。原普通变量读取后与受控配置合并；不运行首次初始化脚本创建替代资源。

## 发布版本适用性

只接受官方正式稳定发布，解析到固定提交并核对组件版本。目标提交还需有经过迁移审查的 `release/cloudflare-update.json`：

```json
{
  "controlProtocol": 1,
  "minimumControlProtocol": 1,
  "automaticUpdate": "allowed",
  "d1Compatibility": "additive"
}
```

仓库默认值是 `manual/unreviewed`。只有在审查该版本 D1 迁移后才允许改为自动安装；缺声明、破坏性迁移或必须绝对停写的发布走人工流程。本实现支持当前平面数字编号 SQL 目录，不支持嵌套或重复数字编号。

计划自行 SELECT 原 `d1_migrations`，不调用会初始化表的 `wrangler d1 migrations list`。缺少历史表、读取失败、数据库超前或历史不连续时阻止安装。

## 更新操作

控制台超管登录后自动检查并提示新版，自动发现不构建、不上传、不安装。员工和集成密钥不能发起。

点击侧栏版本更新（Version updates）中的检查更新（Check for updates），或准备更新（Prepare update）：旧服务继续运行，工作流构建并上传双 Worker，读取只读计划，保存精确版本 ID 和制品摘要。准备结束进入 `ready`，释放占用，24 小时内可安装。

点击暂不安装（Not now）只关闭弹窗。点击确定安装新版本（Confirm installation）并完成备份、中断及必要接管确认后，安装工作流先获取并核验工具与迁移文件，再启维护、迁移原 D1、激活准备的两个版本。版本、自身原库读取、静态资源和请求准入核验通过后，关闭维护、确认恢复、成功解锁并刷新。

弹窗不展示迁移数量、文件或 SQL，保留提示：**安装阶段服务暂时不可用，安装成功后自动恢复。**

## 失败与恢复

浏览器关闭不取消已发起安装，重新登录按原 UUID 查询。触发响应丢失、工作流取消、迁移或激活结果不明时，不重新派发或自动清锁。

状态存放于原 D1 `system_config` 的 `__OCTAFUSE_UPDATE_` 命名空间，以有界记录和条件事务处理占用；普通配置 API 不展示或允许修改。发布缓存短租约与安装占用分离，安装占用不自动到期抢占。

异常时按 UUID 查看 Actions 运行，并核对实际双 Worker 部署、D1 迁移历史、维护状态及准备产物。确认没有仍在执行的迁移/发布后再人工修复；不要直接删除内部记录。当前没有自动解锁或恢复接口。关闭功能配置也不会释放已有占用。

应用回退不撤销 D1 迁移，Time Travel 可能影响恢复点后的写入；本功能不自动执行这两种恢复。维护缓存等待也不证明全球旧请求排空，严格停写或存在同库外部写入者时采用人工维护。

## 验证边界

本地测试覆盖 SQLite 模拟 D1 的条件事务、签名、阶段、重复请求和失败保护；不能替代真实 Workers 与 D1 验收。生产启用前在独立实例验证完整上传/激活、Secrets 保留、静态资源与授权实时入口，并测量维护窗口。Docker 测试不替代 Cloudflare 验收。
