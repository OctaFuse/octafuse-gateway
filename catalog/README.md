# OctaFuse Catalog

本目录是 OctaFuse Gateway 全部公开静态导入目录的单一事实来源（Single Source of Truth）：

| 路径 | 内容 | 公开 API（官网静态分发） |
| --- | --- | --- |
| `providers.json` | 供应商导入模板（端点、协议、预设请求头、多语言展示名与链接） | `/api/catalog/providers` |
| `models/*.json` | 模型模板，按厂商与模型类型拆分（LLM / Image / ASR / TTS / Embedding） | `/api/catalog/models`、`/api/catalog/models-by-vendor/{vendor}` |
| `provider-models/*.json` | 各供应商当前支持的上游模型名称、操作与标准模型 ID 映射 | `/api/catalog/provider-models` |
| `mcp-servers.json` | 远程 Streamable HTTP MCP 服务接入模板 | `/api/catalog/mcp-servers` |
| `vendors.json` | 厂商 `key` 与显示名字典 | 由官网构建页与校验读取 |
| `examples/` | 模型模板字段样例与说明（不进入公开 API） | — |

## 校验

修改本目录任意文件后，在仓库根目录运行：

```bash
npm run check:catalog
```

如需同时核对本地并列 `../octafuse-website/catalog/` 是否一致，可追加 `-- --check-website-sync`（仓库不在同级目录时可通过 `OCTAFUSE_WEBSITE_ROOT` 指定路径）。

## 免发版同步与分支约定

- **贡献分支规则**：依据 [`CONTRIBUTING.md`](../CONTRIBUTING.md) 的贡献规则，所有目录新增与修正请统一向 **`develop`** 分支提交 PR（不要直接改 `main` 或 `octafuse-website/catalog/`），提交前在仓库根目录运行 `npm run check:catalog`。
- 合并到 `develop` 后，`.github/workflows/sync-catalog.yml` 会先执行 `npm run check:catalog` 与单测，再将本目录自动同步至 `OctaFuse/octafuse-website/catalog/`，由官网 Cloudflare Pages 静态发布，线上 Admin 在缓存刷新后读取。
- `.github/workflows/release.yml` 已配置 `paths-ignore: ["catalog/**"]`，仅修改本目录合入 `main` 同样**不会**触发 Gateway 发版或 Docker 镜像构建。
- **兼容性注意**：由于 `develop` 上的目录改动会同步到官网供线上实例读取，新增或修改依赖未发布新协议/新字段的模板前，请确保旧版 Admin 解析能够兼容或忽略未知字段。
