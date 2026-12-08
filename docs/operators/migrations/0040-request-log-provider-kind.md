# 0040：请求日志供应商类型快照与查询解耦

三库脚本：`packages/core/migrations-{d1,postgres,mysql}/0040_request_log_provider_kind.sql`。Postgres 脚本会设置 `search_path` 为 `octafuse_gateway`，并使用 `IF NOT EXISTS`。MySQL 使用 `VARCHAR(128) NULL`。D1 额外创建基于规范化 UTC 时间的表达式索引 `idx_request_logs_utc_created_at`。

## 变更

`api_key_request_logs` 新增一列，不改已有历史行数据：

- `provider_kind`：可空文本（D1 / Postgres 为 `TEXT`，MySQL 为 `VARCHAR(128) NULL`），无默认值。记录请求发生时的供应商类型（`providers.kind`）；空串表示当时供应商尚未分类，`NULL` 表示历史日志或非模型供应商请求。
- `idx_request_logs_utc_created_at`（仅 D1）：在 `strftime('%Y-%m-%dT%H:%M:%fZ', created_at)` 上创建索引，使查询在无需重写存量行的前提下统一匹配旧 UTC 文本与 ISO 时间戳。

配套的功能：

- Proxy 在写入 `api_key_request_logs` 时同步落库 `provider_kind` 快照（覆盖对话、图像、音频及实时语音等请求入口）。
- Admin 与 Core 移除 D1 / Postgres / MySQL 三端请求日志查询与分析查询中针对 `providers`、`models`、`model_tags`、`users`、`api_keys` 的跨表 SQL `JOIN` 与子查询，改为应用层展开筛选与批量补全。
- 删除供应商后，历史请求日志、用量分析与可靠性分析仍可保留其供应商类型快照并支持按类型筛选。

## 步骤

1. 备份后对目标库执行对应 `0040_request_log_provider_kind.sql`（或官方 migrate）。若 `api_key_request_logs` 数据量较大，请在低峰期执行；D1 构建表达式索引时会扫描存量行。
2. 再滚动更新同版本 Proxy 与 Admin。

顺序有要求：新版 Proxy 写入请求日志、新版 Admin 查询日志与分析报表时都会直接读写 `provider_kind` 列，列不存在时会报错。旧版 Proxy / Admin 配合已迁移的库没有问题。

## 回滚

先回退 Proxy / Admin。回退后新写入的请求日志不再记录 `provider_kind` 快照，日志与分析查询恢复为旧版关联逻辑。新增列及 D1 表达式索引可以保留；确需删除时，D1 需先执行 `DROP INDEX IF EXISTS idx_request_logs_utc_created_at`，再执行 `ALTER TABLE api_key_request_logs DROP COLUMN provider_kind`（D1 需要 SQLite 3.35+），会丢失已采集的历史快照，请先导出。
