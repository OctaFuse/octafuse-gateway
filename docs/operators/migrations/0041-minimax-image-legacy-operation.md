# 0041：MiniMax 生图旧版能力迁移与适配器名称统一

三库脚本：`packages/core/migrations-{d1,postgres,mysql}/0041_minimax_image_legacy_operation.sql`。Postgres 脚本会设置 `search_path` 为 `octafuse_gateway`；MySQL 在更新 `model_surfaces` 时使用 `INNER JOIN` / `LEFT JOIN` 写法，避免同表子查询更新限制。

## 变更

纯数据更新（DML，无表结构变更，可重复执行幂等），仅影响库中存在 MiniMax 生图路由或入口的环境；未配置 MiniMax 生图路由的环境将更新 0 行：

1. 将 `model_routes` 中 `upstream_protocol = 'minimax'`、`adapter = 'minimax-image'` 且 `upstream_operation = 'images.generations'` 的行，改为 `upstream_operation = 'images.generations.legacy'`。
2. 将 `model_routes` 中 `upstream_protocol = 'minimax'`、`adapter = 'passthrough'`、`upstream_operation = 'images.generations'` 且 `lower(provider_model_name) LIKE 'image-01%'` 的行，改为 `upstream_operation = 'images.generations.legacy'`。
3. 将上述透传路由所属 `route_pool_id` 对应的 `model_surfaces`（`request_protocol = 'minimax'`、`request_operation = 'images.generations'`，且同 `(model_id, route_group)` 尚未存在 `images.generations.legacy`）改为 `request_operation = 'images.generations.legacy'`。
4. 将未正式发布过的旧适配器 ID `minimax-h3-image` / `minimax-h3-image-edit` 统一迁至 `upstream_protocol = 'minimax'` 与 `adapter = 'minimax-image-generation'` / `'minimax-image-edit'`。

配套的能力：

- MiniMax 新版生图（`MiniMax-H3-Image*` 及后续模型）收口至 `minimax` 协议下的 `images.generations`（`POST /minimax/v1/images/generations`）与 `images.edits`（`POST /minimax/v1/images/edits`），OpenAI 兼容适配器分别为 `minimax-image-generation` 与 `minimax-image-edit`。
- 旧版 `image-01` / `image-01-live` 透传入口保留在 `images.generations.legacy`（`POST /minimax/v1/image_generation`）。

## 步骤

1. 备份后对目标库执行对应 `0041_minimax_image_legacy_operation.sql`（或运行官方 `migrate` 镜像）。
2. 立即滚动更新同版本 `v2.23.0` 的 Proxy 与 Admin。

顺序说明：若库中存在旧版 MiniMax `image-01*` 生图路由，需在同一维护窗口内先执行 `0041` 再切换至新版 Proxy / Admin，避免旧版服务无法识别 `images.generations.legacy`；未配置 MiniMax 生图路由的环境为 0 行更新，无业务影响。

## 回滚

先回退 Proxy / Admin 至 `v2.22.0`。若此前存在被迁移的 `image-01*` 路由或入口，将对应 `model_routes.upstream_operation` 与 `model_surfaces.request_operation` 从 `images.generations.legacy` 改回 `images.generations` 即可（建议执行前备份 `model_routes` 与 `model_surfaces` 相关行）。
