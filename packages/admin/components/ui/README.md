# 管理后台表单控件

适用于登录（Login）、仪表盘（Dashboard）和所有网关管理页。组件从 `@/components/ui/controls` 引入，样式由 [globals.css](../../app/globals.css) 中的 `.ui-*` 规则提供。页面负责字段宽度、列数和换行，控件负责高度、留白和焦点。普通输入与原生单选保留 HTML 属性和 ref，数字使用 `<Input type="number" />`，金额和倍率沿用 [FinancialInput](../financial-value.tsx)。

| controlSize | 高度 | 使用场景 |
|---|---|---|
| standard（默认） | 40px | 表单、筛选栏、同行操作 |
| compact | 36px | 下拉搜索、请求头 |
| dense | 32px | 密集设置、图标按钮 |
| large | 最小 48px | 登录表单、双行身份选项 |

- **编辑弹窗与表单层级**（管理后台全部页面的表单与弹窗统一遵循）：
  - 多标签编辑弹窗使用固定高度（如 `h-[min(720px,90dvh)]` / `h-[min(800px,90dvh)]`），头部标题栏采用单行 `编辑xxx | 名称`；主标签栏、视图切换器（如「表单 / JSON」）和分段切换共用 `.ui-pill-tabs` / `.ui-pill-tab`（按钮用 `aria-selected="true"` / `aria-pressed="true"`，包裹式单选标签用 `data-active="true"`）。
  - 弹窗内容区统一使用浅灰画布（`.ui-dialog-body`，`#f6f7f9`）+ 白色圆角卡片（`.ui-dialog-card`，`p-5`），弹窗底栏统一为白底 `border-t border-gray-200 bg-white`；列间距 `gap-4`/`gap-5`，卡内字段间距 `space-y-4`。
  - 文字层级严格区分：卡片/分组标题用 `.ui-section-title`（`14px`、`text-gray-900`），字段标签用 `.ui-label`（`12px`、`text-gray-600`、`mb-1.5`；横向设置表单 `.label` 同为 `12px` `#52525b`），辅助说明用 `.ui-field-hint`（`12px`、`text-gray-500`），禁止字段标签字号大过分组标题。
  - 离散选项按钮（如模型类型、星期时段）选中态统一使用高对比深色实底 `border-gray-900 bg-gray-900 text-white`。
- 文本、日期和数字使用 `Input`，多行普通文本使用 `Textarea`；可编辑的 JSON 字段优先使用 [JsonEditor](../json-editor.tsx)（统一浅色示例占位、实时语法/对象校验与一键格式化），只读 JSON 展示使用 [JsonViewer](../json-viewer.tsx)（统一浅色语法高亮、大文本保护与可选复制）。用 `UnitInput` 放置秒数等不可点击的单位，外框负责聚焦状态。用 `FileInput` 透传文件类型和多选约束。
- 单选和复选使用 `Radio`、`Checkbox`。分段单选采用包裹式标签和 `sr-only`，由标签呈现键盘焦点。使用 `Switch` 时，由页面决定更改草稿还是立即提交。
- 用 `Field` 的 `htmlFor` 关联控件的 `id`。错误由业务侧提供文案，用 `aria-invalid` 和 `aria-describedby` 关联。可聚焦的自定义操作使用 `ui-focus`，避免额外叠加焦点环。
- `Button` 默认不提交表单。图标按钮要传本地化的 `aria-label`。搜索框自定义清除行为时传 `clear`，清空后焦点回到输入框。
- `PasswordInput` 仅负责本地输入值的遮罩和显隐。登录和 MCP 测试通过 `visible` 与 `onVisibleChange` 控制显隐。供应商密钥的明文读取、权限检查和脱敏预览保留在业务层。
- 固定单选使用 `NativeSelect`。分组多选复用 [GroupedFilterPicker](../grouped-filter-picker.tsx) 和 [TreeFilterPicker](../tree-filter-picker.tsx)。允许手输的供应商模型名称（Provider model name）使用独立的 [ProviderModelCombobox](../../app/gateway/routes/components/provider-model-combobox.tsx)。列表高亮和已保存的字段值分开处理。
- `useDropdown` 的面板与触发器放在同一个相对定位容器中。外部点击或焦点离开只收起面板。Esc 由最内层处理并恢复触发器焦点，外层弹窗忽略已处理的按键和输入法组合事件。

## 浏览器验收

在仓库根目录运行 `npm run dev:admin:node`，另开终端运行 `npm run test:browser -w @octafuse/admin`。测试使用本机 Chrome 打开路由页和仪表盘，拦截 API 请求并返回固定数据，不需要登录或写入数据库。Admin 默认地址为 `http://localhost:8789`，可用 `ADMIN_TEST_ORIGIN` 指定其他本地地址。

1. 在路由页沿搜索、状态、模型和供应商按 Tab，检查同排高度一致、焦点不叠加。多选搜索后按 Esc，应返回触发按钮。点击其他字段时焦点应跟随点击。
2. 在路由编辑弹窗临时修改路由组，打开供应商模型长列表。分别在搜索框和按 Tab 进入的滚动列表按 Esc，确认焦点回到主输入框，弹窗和路由组草稿保留。再按 Esc 才退出。收起列表后按 ↑，末项应高亮且完整可见，按 Enter 应选中该项。取消搜索后重新打开应显示全部候选。
3. 查看窄屏、缩放及长列表下的面板方向、滚动与边缘裁切。请求日志（Request Logs）与路由共用树形筛选器，同步抽查多选、半选与清空。
4. 在系统配置（System config）切到路由与超时，点击数字和单位，确认仅出现一层焦点框。分别打开仪表盘与日志的时间范围，核对起止日期和同行刷新按钮。
5. 在隔离环境用测试值检查登录、REST 服务、MCP 服务的密码显隐、请求参数和表单验证。避免在实际环境点击会保存状态、读出密钥或向上游发送请求的操作。
