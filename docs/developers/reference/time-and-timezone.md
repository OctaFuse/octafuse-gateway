# 时间与时区（当前实现）

Gateway 在**存储**、**API 输出**、**Admin 显示/输入**与**日界统计**上采用分层口径。本文记录当前代码契约，便于 review 与跨模块对照。

## 总览

```mermaid
flowchart LR
  subgraph storage [存储层]
    PG["Postgres timestamptz"]
    D1["D1 datetime('now') UTC"]
  end
  subgraph api [API 层]
    Norm["normalizeApiTimeFields → ISO 8601 Z"]
    Query["start_date/end_date UTC 字符串"]
  end
  subgraph admin [Admin UI]
    BTZ["system_config.BUSINESS_TIMEZONE"]
    Picker["DashboardRangeControl 墙钟输入"]
    Row["formatGatewayDateTime(raw, businessTz)"]
    Day["getBusinessDayWindow → 今日 KPI"]
  end
  PG --> Norm
  D1 --> Norm
  Norm --> Row
  BTZ --> Picker
  BTZ --> Row
  BTZ --> Day
  Picker -->|"墙钟 → UTC"| Query
  Query --> storage
```

| 维度 | 口径 | 说明 |
|------|------|------|
| 数据库写入 | **UTC** | 各驱动统一存 UTC instant |
| API 响应时间字段 | **ISO 8601 UTC（`Z`）** | `normalizeApiTimeFields` 深度归一化 |
| API 查询 `start_date` / `end_date` | **UTC** | 格式 `YYYY-MM-DD HH:mm:ss`（无 `Z`） |
| Admin 逐条时间戳显示 | **`BUSINESS_TIMEZONE`** | `useGatewayDateTime()` → `formatGatewayDateTime(raw, tz)` |
| Admin 时间范围自定义输入 | **`BUSINESS_TIMEZONE` 墙钟** | `DashboardRangeControl` 在 UI 按业务时区输入/回显，Apply 后转 UTC 查询 |
| 「今日 / 日界」统计 | **`BUSINESS_TIMEZONE`** | `getBusinessDayWindow` |
| 仪表盘趋势分桶 | **`BUSINESS_TIMEZONE` 墙钟** | `queryRequestTimeseries` 按业务时区截断小时/日；横轴显示该墙钟，不把 bucket 当 UTC |

Admin 登录后通过 `GET /admin/business-timezone` 加载当前业务时区（`BusinessTimezoneProvider`）；Config 页保存 `BUSINESS_TIMEZONE` 后会刷新 Provider。

## 1. 存储：一律 UTC

### PostgreSQL

Drizzle schema 中时间列使用 `timestamp(..., { withTimezone: true, mode: 'string' })`，底层为 `timestamptz`，语义为 UTC instant。

- 实现：`packages/core/src/storage/drizzle/schema.pg.ts`
- 迁移：`packages/core/migrations-postgres/0001_baseline.sql`

### D1 / SQLite

时间列多为 `TEXT`，默认值 `datetime('now')`。SQLite 的 `datetime('now')` 返回 UTC，形态为 `YYYY-MM-DD HH:MM:SS`（无偏移后缀）。

- 迁移：`packages/core/migrations-d1/0001_baseline.sql`（示例：`created_at TEXT NOT NULL DEFAULT (datetime('now'))`）

### MySQL

与 Postgres 对齐，迁移目录：`packages/core/migrations-mysql/`。

### 应用层写入

业务代码写入时间时，普遍使用 `new Date().toISOString()` 或 `toISOString().slice(0, 19).replace('T', ' ')` 等形式，语义均为 UTC。

## 2. API 输出：统一 ISO 8601 UTC

对外 Admin / 部分 Proxy 响应在序列化前经 `normalizeApiTimeFields` 处理（`packages/core/src/lib/time-format.ts`）：

- **D1 / SQLite 无时区串**（`YYYY-MM-DD HH:MM:SS`）：按历史约定视为 UTC，输出 `YYYY-MM-DDTHH:MM:SS.000Z`。
- **PostgreSQL 等带偏移或 `T` 分隔的串**：经 `Date` 解析后统一为 `toISOString()`（带 `Z`）。

约定的时间字段名（`API_TIME_KEYS`）：

- `created_at`
- `updated_at`
- `budget_reset_at`
- `before_budget_reset_at`
- `after_budget_reset_at`
- `last_active_at`

下游门户调用 `{GATEWAY_MASTER_URL}/api/admin/*` 时，应把上述字段当作 **UTC instant**，自行按产品需求转换展示时区。

## 3. Admin UI：显示与筛选 = 业务时区

Admin 前端格式化函数位于 `packages/admin/lib/datetime.ts`：

- `parseGatewayDateTime(raw)`：将 API 串（含 D1 无 `Z` 形态）解析为 `Date`（UTC instant）。
- `formatGatewayDateTime(raw, timeZone?)`：用 `Intl.DateTimeFormat` 渲染；列表/详情页通过 **`useGatewayDateTime()`** 传入 `BUSINESS_TIMEZONE`。

时间范围组件 `DashboardRangeControl`（`packages/admin/components/dashboard/DashboardRangeControl.tsx`）：

- 滚动范围（`1h`、`7d` 等）按当前时刻向前推算，日历范围（今天、本周、本月）从业务时区对应日期的零点开始，本周从周一算起。换算见 [analytics-range.ts](../../../packages/admin/lib/analytics-range.ts)。
- **自定义范围**：`datetime-local` 按 **业务时区墙钟** 输入/回显（`utcApiToZonedInput` / `zonedInputToUtcApi`，算法见 `@octafuse/core/lib/business-timezone`），Apply 后转为 UTC `start_date` / `end_date` 查询 API。
- 标签展示当前业务时区（如 `Asia/Shanghai (GMT+8)`）。

换算工具：

- Core：`packages/core/src/lib/business-timezone.ts`（`utcApiToZonedInput`、`zonedInputToUtcApi` 等）
- Admin 封装：`packages/admin/lib/business-timezone-client.ts`

因此：**无论管理员浏览器本地时区为何**，同一 `BUSINESS_TIMEZONE` 下看到的逐条时间戳与自定义筛选输入一致；与「今日」KPI 日界口径对齐。

## 4. `BUSINESS_TIMEZONE`：日界 + Admin 显示

### 配置来源

- 键：`system_config.BUSINESS_TIMEZONE`
- 种子默认：`UTC`（`packages/core/migrations-{d1,postgres,mysql}/0002_seed.sql`）
- Admin Config 页：`/gateway/config` →「基础与计费」→「业务时区」
- 读取 API：`GET /admin/business-timezone` → `{ business_timezone }`
- 非法或未配置 IANA 名称时回落 `UTC`（`getBusinessTimezone`）

### 行为

`getBusinessDayWindow(now, businessTimeZone)` 根据业务时区计算「今天」的 `dateKey`，并返回与 DB `created_at` 比较的 **UTC 边界字符串**（`startUtcSql`、`endExclusiveUtcSql`）。

主要调用点：

- Admin 仪表盘「今日」卡片：`dashboard-service.ts` → `getAdminStatsService`
- Admin 仪表盘趋势（Trend analysis）：`queryRequestTimeseries` 按 `BUSINESS_TIMEZONE` 把 `created_at` 截成小时或日，bucket 是该时区墙钟（`YYYY-MM-DD` / `YYYY-MM-DD HH:MM:SS`）。横轴用 `formatDashboardBucketLabel` 按同一时区格式化，不把数字再当成 UTC。Postgres 使用 `AT TIME ZONE`（含夏令时）。D1 / MySQL 按查询窗结束时刻的偏移平移 UTC 朴素时间；无夏令时的时区（如 `Asia/Shanghai`）与日界一致，跨夏令时切换的那一小时可能落在相邻桶。Dashboard 日历快捷（今天 / 本周 / 本月）经 `useAnalyticsRange` 在业务时区加载后重算。
- Admin 全站时间列与自定义时间窗（见上一节）
- 用户详情「周期额度重置时间」：`datetime-local` 按业务时区墙钟回显，保存时转回 UTC
- 集成密钥「最近使用」、供应商额度弹层的检查时间与窗口重置时间：`formatGatewayDateTime` + `BUSINESS_TIMEZONE`
- 模型官方分时时段（`models.pricing_profile.schedule`）与路由分时时段（`price_override.schedule`）：`formatLocalHhMm` 与 `formatLocalIsoWeekday` 都按业务时区取墙钟时刻与 ISO 星期（1=周一 … 7=周日），不用 UTC weekday；评估时刻为请求进入 Gateway 的 `request_started_at_ms`。两层共用同一时区与同一锁定时刻。

### 分时时段的星期

窗口可选 `days`（ISO 1–7）。省略表示每天循环，与历史「每日时段」一致。跨午夜窗口的 `days` 锚定**开始日**：周五 `22:00–06:00` 在周六 03:00 仍命中。`pricing_audit` 的目录时段写在 `snapshot.standard.schedule`（以及 supplier / user_charge 的 `catalog_schedule`），路由时段仍写在对应侧的 `schedule`，均含 `local_time`、`local_weekday` 与 `evaluated_at_utc`。

### 模型官方时段与路由时段

计费是两层叠乘，不是二选一：

1. **官方当刻价**：`models.pricing_profile` 选档后再乘模型 `schedule` 命中倍率（未命中为 1）→ 写入 `standard_cost`。
2. **自家溢价 / 让利**：再乘路由 `charged_factor` / `metered_factor` 与路由 `schedule` 得到路由侧金额；若用户配置了该模型的计费倍率，再按 `USER_CHARGED_COST_FACTOR_MODE` 合成最终 `charged_cost`（`metered_cost` 不受用户倍率影响）。

因此 `charged / standard` 只反映相对官方当刻价的折扣或溢价。模型未配置官方时段时，路由可自由配窗口；一旦模型配置了官方时段，路由两侧窗口集合必须与官方窗口完全一致。保存模型时若官方窗口集合变化，已配置时段的路由（含未激活）会被重置为同一套窗口（窗口倍率恢复为 1）；尚未配置时段的路由保持为空。

API 文档中的相关说明见 [`docs/developers/api/admin.md`](../api/admin.md)（时间与时区约定一节）。

## 5. 小结与常见误解

| 误解 | 实际 |
|------|------|
| 「Admin 显示按浏览器本地时区」 | **已统一为 `BUSINESS_TIMEZONE`**（2026-07 起） |
| 「时间范围标签写 UTC 就是按 UTC 输入」 | 旧版自定义输入曾误用浏览器本地；现按 **业务时区墙钟** |
| 「D1 存的是本地时间」 | D1 `datetime('now')` 与代码约定均视为 **UTC** |
| 「API 返回本地时间」 | API 统一 **ISO 8601 UTC（Z）**；查询参数 `start_date`/`end_date` 亦为 **UTC** |
| 「趋势横轴是 UTC」 | 桶与横轴为 **`BUSINESS_TIMEZONE` 墙钟**；存储与查询边界仍是 UTC |

## 相关代码索引

| 模块 | 路径 |
|------|------|
| 业务时区读取、日界窗口、UTC↔墙钟换算 | `packages/core/src/lib/business-timezone.ts` |
| 分时时段本地时刻 / ISO 星期 | `packages/core/src/db/pricing-schedule.ts` |
| Admin 时区 Provider / Hook | `packages/admin/components/BusinessTimezoneProvider.tsx` |
| Admin 时间格式化 Hook | `packages/admin/lib/use-gateway-datetime.ts` |
| API 时间归一化 | `packages/core/src/lib/time-format.ts` |
| Admin 显示格式化 | `packages/admin/lib/datetime.ts` |
| 分析时间窗 | `packages/admin/lib/analytics-range.ts` |
| 时间范围 Picker | `packages/admin/components/dashboard/DashboardRangeControl.tsx` |
| 业务时区 API | `packages/admin/lib/routes/admin/business-timezone.ts` |
| 仪表盘今日统计 | `packages/admin/lib/services/admin/dashboard-service.ts` |
| 趋势分桶 SQL | `packages/core/src/db/request-timeseries-bucket.ts` |
| 趋势横轴 | `packages/admin/components/dashboard/format-dashboard-bucket.ts` |
| Config UI | `packages/admin/app/gateway/config/page.tsx` |
