# Docker 内置版本更新

本文属于部署运维文档。控制台超管可点击侧栏底部版本号，打开版本更新（Version updates）菜单。手动检查发现新版后先下载准备，准备完成再明确确认安装。普通员工和集成密钥不能发起更新。

## 支持条件

- Linux 本机 Docker Engine，同一固定 Compose 项目中的一个代理服务和一个管理后台，三个组件使用版本一致的官方预构建镜像。
- 两个应用和迁移服务连接同一个已有 Postgres 或 MySQL；数据库引擎镜像不参与更新。禁止同时存在其他同库写入者。本机检查只能发现已知的 Gateway 容器，部署者仍须确认不存在其他机器上的写入者。
- MySQL 的字符集和排序规则须沿用已有部署（仓库示例为 `utf8mb4` / `utf8mb4_unicode_ci`），否则已有迁移可能因外键列排序规则不兼容而失败。更新工具不修改数据库服务器配置。
- 应用禁用 `AUTO_MIGRATE`，使用目标迁移镜像显式迁移；无需为更新功能新增数据库表。
- 首次仍须手工部署包含更新接口及代理读库脚本的版本。旧版本无法通过尚不存在的按钮完成接入。
- 允许停机和在途请求（包括流）中断。没有自动备份、自动回滚、零停机、定时安装或异常任务续跑。发布说明要求的手工配置调整须事先完成。

Cloudflare / D1、远程 Docker context、Windows daemon、多机和自定义服务启动命令不支持这条更新路径。

## 首次接入

以 `/opt/octafuse` 为专属部署目录，目录路径只能包含英文字母、数字、`_`、`-`、`.`、`/`。该绝对路径必须在宿主机、后台和工具容器内保持相同。不要挂载宿主机根目录。

```text
/opt/octafuse/
  gateway.compose.yml
  gateway.update.yml
  .env.gateway
  images.current.yml
  secrets/update-admin-key
  updates/
```

1. 沿用已有业务配置，将 [gateway.update.yml](../../../docker/examples/gateway.update.yml) 复制到部署目录；保留数据库连接、端口和卷设置。更新覆盖文件使用已有应用网络，不新建数据库或应用网络。
2. 在系统 → 集成密钥（Integration Keys）创建独立密钥，**仅授予 `config.read`、`config.write`**，将明文保存为 `secrets/update-admin-key`。不要写入 Git、浏览器、环境变量或命令参数。
3. 为目录设置 `0700`，为 `.env.gateway`、密钥及可选仓库凭据文件设置 `0600`。后台需要写入部署目录并访问 Docker socket；授予这些挂载意味着后台具备本机容器管理能力，只对可信控制台开放。
4. 预先准备独立工具镜像并固定其版本或摘要。工具镜像由 `.github/workflows/octafuse-update-image.yml` 手动发布，应用更新不会自动替换工具。本地首次验证可在仓库根构建：

```bash
docker build -f Dockerfile.update -t ghcr.io/octafuse/octafuse-gateway-update:2.0.0 .
```

`2.0.0` 是独立工具版本的示例，配置前须确认对应镜像已构建或发布并已拉到本机。必须使用 `io.octafuse.update.protocol=2` 的工具，目标迁移镜像必须带只读 `--plan --format json` 能力。协议 1 工具不支持下载后再次确认，接入前须手工部署兼容后台和工具。

在原 `.env.gateway` 增加：

```dotenv
OCTAFUSE_UPDATE_HOME=/opt/octafuse
OCTAFUSE_UPDATE_PROJECT=octafuse
OCTAFUSE_UPDATE_NETWORK=octafuse_default
OCTAFUSE_UPDATE_HELPER_IMAGE=ghcr.io/octafuse/octafuse-gateway-update:2.0.0
```

项目和网络名必须使用现有值。Compose 覆盖文件向后台注入 `OCTAFUSE_UPDATE_ENABLED=true`，不接入时默认关闭。工具不发布端口、不使用 `privileged`、不自动重启，也不在退出后自动删除。

手工创建 `images.current.yml`，仅列出三个组件**当前已部署版本**的 `image` 字段。以下 `vX.Y.Z` 须替换为真实稳定版本，不能使用 `latest`：

```yaml
services:
  gateway-proxy:
    image: ghcr.io/octafuse/octafuse-gateway-proxy:vX.Y.Z
  gateway-admin:
    image: ghcr.io/octafuse/octafuse-gateway-admin:vX.Y.Z
  migrate:
    image: ghcr.io/octafuse/octafuse-gateway-migrate:vX.Y.Z
```

保留原 `.env.gateway` 中三个 `GATEWAY_*_IMAGE`，基础模板解析仍需要它们；最后一个覆盖文件决定实际镜像。先手工验证并重新部署接入配置，此后**所有人工命令都须使用同一组文件和项目名**：

```bash
docker compose --project-directory /opt/octafuse -p octafuse \
  --env-file /opt/octafuse/.env.gateway \
  -f /opt/octafuse/gateway.compose.yml -f /opt/octafuse/gateway.update.yml \
  -f /opt/octafuse/images.current.yml --profile migrate config --quiet

docker compose --project-directory /opt/octafuse -p octafuse \
  --env-file /opt/octafuse/.env.gateway \
  -f /opt/octafuse/gateway.compose.yml -f /opt/octafuse/gateway.update.yml \
  -f /opt/octafuse/images.current.yml --profile migrate pull gateway-proxy gateway-admin migrate

docker compose --project-directory /opt/octafuse -p octafuse \
  --env-file /opt/octafuse/.env.gateway \
  -f /opt/octafuse/gateway.compose.yml -f /opt/octafuse/gateway.update.yml \
  -f /opt/octafuse/images.current.yml up -d --no-deps gateway-proxy gateway-admin
```

官方公开镜像通常可匿名拉取。如需 GHCR 认证，将仅供拉取的 Docker `auths` 配置保存为 `secrets/registry-config.json`（`0600`）。工具仅从该固定路径复制到容器临时目录，不继承宿主机其他凭据，不支持外部 `credsStore` / `credHelpers` 程序。不要输出完整 Compose 展开结果、凭据或数据库连接串。

## 操作与成功门槛

登录后的自动检查只访问官方 Release API，发现新版后显示站内提示，不下载、不安装。版本发现排除草稿和预发布，成功缓存十分钟，失败保留上次结果并退避。未接入 Docker 的部署仍可检查版本并查看手动更新指引。

点击侧栏版本菜单中的检查更新（Check for updates），发现新版且已接入 Docker 时，前台阻塞展示下载准备。后台取得准备锁并启动独立准备工具；工具解析固定 Compose 配置，拉齐三个目标镜像并锁定实际仓库摘要，读取只读迁移计划，保存 24 小时有效的准备记录，然后结束并释放准备锁。准备期间旧版服务维持原状态，不启维护、不启动新版应用、不执行数据库结构变更。

下载完成显示确认安装（Confirm installation）弹窗，并醒目提示：**安装阶段服务暂时不可用，安装成功后自动恢复。** 操作者勾选数据库/部署备份与发布说明确认、停机和在途请求中断确认，当前为人工维护时还须确认接管。可以选择暂不安装（Not now）；此时旧版继续运行，等待确认不占维护写锁。

选择暂不安装后，刷新或重新登录不会强制再次打开确认弹窗，可从侧栏版本菜单返回已准备的更新。准备记录过期后，安装按钮禁用，需要重新下载准备。登录后的自动检查只显示新版通知，不会替操作者下载或确认安装。

只有明确点击确定安装后，后台重新取全局排他锁，复核本次 UUID、准备指纹、有效期、当前版本、配置和本地镜像，再启动独立安装工具。安装工具重读迁移计划和维护状态，通过专用密钥开启并直接读回维护，确认代理传播后停止两个旧应用；确认退出后执行迁移、重建和恢复校验。安装阶段不重新下载，迁移使用固定摘要和 `--pull never`，重建额外使用 `--no-build`。准备已过期、镜像被删、配置或迁移历史变化时须重新准备。

浏览器保存本次 UUID，每三秒串行查询；后台重启时等待重连。关闭浏览器不停止正在执行的工具，但准备结束只会进入 ready，绝不会替用户确认安装。会话失效须重新登录；等待超时不取消执行或改变维护。安装成功并确认维护关闭、服务恢复后整页刷新加载新资源。

迁移使用带本次 UUID 名称的保留容器，由 daemon 状态证明退出码为零。迁移成功后原子提交新的 `images.current.yml`。该文件采用 JSON 格式（也是有效 YAML），表示期望镜像，不能作为成功证明。原文件保存在本次目录中。

新应用须匹配目标版本，后台直接读库确认维护仍开启，代理维护标记存在，并在实际代理容器内执行独立连接、无缓存的维护配置读库检查。全部通过后才用专用密钥关闭维护并重新读库；随后等待代理缓存刷新，再次检查版本、后台读库和代理自身读库明确为关闭，最后写成功并释放锁。

更新持锁时，维护页面禁止结束维护和延期。服务端也拒绝竞争写入，仅允许匹配专用密钥、UUID、安装模式及相应阶段的工具开启固定维护配置或提交 `enabled:false`；准备模式无权写维护。界面不会用 HTTP 200、容器健康或维护标记消失单独推断成功。

## 失败与人工处理

状态保存在 `updates/<UUID>/status.json`，另有 `request.json`、`prepared.json`（摘要、指纹、计划和有效期）、`installation.json`（明确确认）及脱敏 `update.log`、`maintenance.previous.json`、`images.previous.yml` 和锁定摘要后的 `images.next.yml`。维护快照可能包含人工维护文案，应随目录限制访问。状态采用 UTC 时间；`maintenanceState` 的 `enabled/disabled/unknown` 是最近确认结果。

- 准备或拉取失败：不停止旧应用、不改变原维护。明确准备工具及计划容器均结束后释放本次锁。ready 仅表示准备完成，不能当作安装成功。
- 进入安装后失败：已经开启的维护不自动关闭，需按实际执行状态核验；准备阶段旧版正常服务不代表安装失败后仍能正常使用。
- 迁移非零退出、超时、启动失败或切换结果不确定：保留锁，标记人工核验；超时会按确定名称停止并重新检查迁移容器，不把结束本地 CLI 当作迁移已结束。
- 关闭响应丢失：以再次读库为准。读回关闭则继续验证；无法读回记未知。关闭后恢复验证失败会如实记录维护已关闭，不声称仍受维护保护。
- 工具或宿主机异常退出：状态接口只展示中断或无法确认，不改写终态、不续跑、不按锁龄解锁。

先查看本项目本次工具容器（`<project>-update-prepare-<UUID>`、`<project>-update-install-<UUID>`）、计划容器（`<project>-plan-<阶段>-<UUID>`）和迁移容器（`<project>-migrate-<UUID>`）的 `docker inspect` 状态、日志，再检查数据库、三个实际镜像和当前覆盖文件。**确认工具与迁移均已停止、没有未知切换动作且数据库状态已核验后**，才能人工删除对应的 `updates/active.lock`，通过原维护界面决定是否恢复。不要删除历史状态来重复执行同一个编号，不要自动退回旧镜像或数据库；部分 DDL 不保证可回滚。整个流程不执行 `down -v` 或全局镜像清理。

## 验证边界

`npm run test:updates` 覆盖工具的顺序和故障路径（流程用例在 Linux 执行）；后台单测覆盖权限、版本和排他锁。完整上线验收须在独立 Compose 项目中分别使用 Postgres、MySQL，验证有/无新 SQL、代理单独断库、迁移超时及流中断的请求日志和计费结果。模拟测试不能代替生产拓扑核验，也不代表所有运行后端均已通过。

可选运行 `node docker/update/database-smoke.mjs`：先构建标签为 `octafuse-proxy:issue-300-test`、`octafuse-admin:issue-300-test`、`octafuse-migrate:issue-300-test` 的本分支镜像，并准备 `postgres:16-alpine`、`mysql:8.4`。脚本仅创建随机命名的隔离网络和临时数据库（不映射端口、不读仓库环境文件），检查后台独立构建产物的更新接口、重复迁移、实际代理读库、缺失配置和断库失败，并清理自己创建的容器和网络。可用 `UPDATE_SMOKE_PROXY_IMAGE`、`UPDATE_SMOKE_ADMIN_IMAGE`、`UPDATE_SMOKE_MIGRATE_IMAGE` 指定测试镜像，`UPDATE_SMOKE_DRIVER` 可单独选择数据库。

后台 Unix socket 流程测试须先用 `esbuild` 将 `packages/admin/lib/updates/linux-update.integration.test.ts` 打包为 Node ESM，再在**未挂载真实 Docker socket** 的一次性 Linux 容器中设置 `OCTAFUSE_UPDATE_SOCKET_TEST=1` 运行；它会在容器内部创建模拟 socket。普通单测默认跳过该组，避免接触宿主机 socket。
