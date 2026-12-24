# 0042：公开模型列表按活跃路由状态检索的索引

三库脚本：`packages/core/migrations-{d1,postgres,mysql}/0042_model_routes_status_index.sql`。

## 变更

在 `model_routes` 上增加索引 `idx_model_routes_status_model_priority(status, model_id, priority DESC)`。

此前仅有的 `idx_model_routes_model_status_group_priority` 以 `model_id` 为前导列，无法在全量拉取 `status = 'active'` 时直接按前缀过滤并按 `(model_id, priority DESC)` 有序扫描。公开模型列表快照查询（`GET /v1/models`、`GET /catalog/models`）依赖这个索引。

## 步骤

1. 备份后对目标库执行对应 `0042_model_routes_status_index.sql`（或官方 migrate）。只加索引，不改列，新旧版本的 Proxy / Admin 都能照常读写，顺序不限。
2. 路由表较大时，Postgres 建索引会持有写锁。可以在低峰先手工执行同名索引再跑迁移，迁移里的 `IF NOT EXISTS` 会直接跳过：

```sql
SET search_path TO octafuse_gateway;
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_model_routes_status_model_priority
  ON model_routes(status, model_id, priority DESC);
```

   `CONCURRENTLY` 不能在事务里执行，需要单独连接运行。MySQL 8 的 `CREATE INDEX` 默认在线，D1 写入会在建索引期间短暂排队。

## 回滚

`DROP INDEX idx_model_routes_status_model_priority`（MySQL 需 `ON model_routes`）。仅影响查询速度。
