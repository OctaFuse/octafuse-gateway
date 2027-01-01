<div align="center">
  <img src="./docs/assets/brand/octafuse-symbol.svg" alt="OctaFuse" width="64" height="64" />
  <h1>OctaFuse Gateway</h1>
  <p>
    <strong>Agent とマルチモーダルワークロード向けのオープンソース自ホスト型 AI ゲートウェイ</strong><br />
    複数プロバイダーのモデル、Agent ツール、リモート MCP サーバーを 1 つのエンドポイントに統合し、高度なルーティング、3 帳簿課金、ログ分析、システム統合を備えています。
  </p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-AGPL%20v3-blue.svg" alt="License: AGPL v3" /></a>
    <a href="https://github.com/OctaFuse/octafuse-gateway/releases"><img src="https://img.shields.io/github/v/release/OctaFuse/octafuse-gateway?sort=semver&display_name=tag&color=2f80ed" alt="Release" /></a>
    <a href="https://github.com/OctaFuse/octafuse-gateway/actions/workflows/verify-package-versions.yml"><img src="https://github.com/OctaFuse/octafuse-gateway/actions/workflows/verify-package-versions.yml/badge.svg" alt="Package Versions" /></a>
    <a href="./.nvmrc"><img src="https://img.shields.io/badge/Node.js-24.x-339933?logo=node.js&logoColor=white" alt="Node.js 24.x" /></a>
    <a href="https://octafuse.dev/en/docs/deploy/cloudflare/"><img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers + D1" /></a>
    <a href="https://octafuse.dev/en/docs/deploy/docker/"><img src="https://img.shields.io/badge/Docker-Postgres%20%2F%20MySQL-2496ED?logo=docker&logoColor=white" alt="Docker" /></a>
  </p>

  <p>
    <a href="https://octafuse.dev/en/">公式サイト</a> ·
    <a href="https://octafuse.dev/en/docs/quick-start/">クイックスタート</a> ·
    <a href="https://octafuse.dev/en/catalog/providers/">プロバイダーカタログ</a> ·
    <a href="https://octafuse.dev/en/catalog/models/">モデルカタログ</a> ·
    <a href="https://octafuse.dev/en/catalog/mcp/">MCP カタログ</a> ·
    <a href="https://octafuse.dev/en/updates/">リリース情報</a>
  </p>

  <p>
    <strong>言語：</strong><a href="./README.md">中文</a> · <a href="./README.en.md">English</a> · 日本語 · <a href="./README.ko.md">한국어</a>
  </p>
</div>

<p align="center">
  <img src="./docs/assets/brand/gateway-flow-ja.svg" width="728" alt="エージェントと業務システムが OctaFuse 経由でモデルやツールを呼び出し、ユーザーごとに使用量、標準価格、仕入原価、請求額を集計します。" />
</p>

> **コントリビューション歓迎**：コード、テスト、ドキュメント、カタログ PR からの参加をお待ちしています。コアメンバー募集については [JOIN_US.md →](./JOIN_US.md) をご覧ください。

## 想定ユーザー

| 対象 | 課題 | OctaFuse の解決策 |
|---|---|---|
| **個人開発者・OPC（一人法人）** | 公式 API、Coding Plan、Token Plan や自前サーバーが分散している | 公式サイトのカタログからワンクリックでインポートし単一の Base URL に統合。Cloudflare Workers + D1 で低コスト運用 |
| **Agent・AI アプリ開発者** | モデルだけでなく Web 検索・ページ取得・MCP ツールもまとめて扱いたい | マルチモーダルモデル、`/v1/tools/*` REST ツール、リモート MCP（内蔵 OAuth 2.0 対応）を同一キー・同一課金で提供 |
| **チーム・AI 基盤運用者** | テナント分離、コスト計算、ロール別権限管理、フェイルオーバーが必要 | 外部システム → ユーザー → API キーの 3 階層、3 帳簿・時間帯別課金、RBAC 権限監査、Docker + Postgres / MySQL 対応 |

## 主な機能

- **マルチプロトコル・マルチモーダル統合**：OpenAI（Chat / Responses / Images / Audio / Embeddings）、Anthropic、Gemini に加え、DashScope、MiniMax、Volcengine Ark、ElevenLabs のネイティブプロトコルとプロトコル変換に対応。[プロバイダー](https://octafuse.dev/en/catalog/providers/) と [モデル](https://octafuse.dev/en/catalog/models/) を公式サイトから同期し、自動為替換算とカスタムプロバイダー用幾何アイコンにも対応しています。[対応能力と境界 →](https://octafuse.dev/en/docs/capabilities/)
- **Agent ツールと MCP 集約**：`/v1/tools/*` で Web 検索・ページ取得・ディープ検索・AI 判定を提供し、`/mcp` でリモート Streamable HTTP MCP サーバーの集約とツール定義レビューを実行可能。内蔵 OAuth 2.0 認可サーバーにより Claude Code、Cursor、VS Code、Codex プリセットから即座に接続できます。[ツール・MCP・OAuth ガイド →](https://octafuse.dev/en/docs/guides/mcp/)
- **高度なルーティングと高可用性**：リクエスト入口ごとに独立したルートプールを持ち、**Prompt Cache 親和（`hash_affinity`）**・重み付きランダム・優先度順・ラウンドロビンの 4 戦略を選択可能。階層フェイルオーバー、サーキットブレーカー、スティッキーセッション、デフォルトパラメータ設定を備えています。[ルーティングガイド →](https://octafuse.dev/en/docs/guides/routing/)
- **3 帳簿課金とマルチテナント統制**：外部システム・ユーザー・API キーの 3 階層と、定期クォータ・永久残高の併用に対応。呼び出しごとに**カタログ価格・調達コスト・ユーザー請求額**を分離記録し、時間帯別倍率・ユーザー別モデル係数・レート制限を設定できます。[課金とクォータガイド →](https://octafuse.dev/en/docs/guides/billing/)
- **管理コンソール・RBAC・ログ分析**：ライブダッシュボード、テーブル結合を排した高速リクエストログ、自動更新対応の利用・信頼性アナリティクス、Playground / Simulator を標準装備。さらにロールベース権限管理（RBAC）、4 つの独立したシークレット閲覧権限、権限監査ログを提供します。[システム統合とログ →](https://octafuse.dev/en/docs/guides/integration/)

## OctaFuse が選ばれる理由

| 観点 | OctaFuse の設計方針 | 主なユースケース |
|---|---|---|
| **Agent 前提の設計** | モデル中継に加え REST 検索/取得ツールとリモート MCP + OAuth 2.0 を標準内蔵 | IDE や Agent に単一エンドポイントでモデルとツールを一括提供 |
| **エッジ + コンテナ両対応** | Cloudflare Workers + D1 と Docker + Postgres / MySQL を同一コードベースで支援 | 個人向けの無料スタートから企業向けの自ホスト本番環境まで対応 |
| **3 帳簿と時間帯別課金** | カタログ単価・実コスト・ユーザー課金を独立計算し平日/週末の倍率設定も可能 | 社内コスト配賦、原価可視化、商用サービス運営 |
| **公式サイトカタログ連携** | プロバイダー・モデル・リモート MCP プリセットを [`catalog/`](./catalog/README.md) で一元管理し `octafuse.dev` へ自動同期、Gateway 本体の更新を待たずに反映可能 | 新モデルの追加、地域別エンドポイント、リモート MCP テンプレートへ即座に追従 |

## 管理コンソール画面

### ルーティング構成とマルチプロトコルのエンドポイント

![OctaFuse ルーティングトポロジとマルチプロトコル入口の概要](./docs/assets/screenshots/routes-overview.webp)

### ライブダッシュボード：トラフィック・成功率・遅延・コスト

![ダッシュボード：トレンド推移、レイテンシ分位、キャッシュ率、エラー内訳](./docs/assets/screenshots/dashboard.webp)

### MCP 集約と内蔵 OAuth 2.0 認可

![MCP & OAuth 2.0：内蔵認可サーバー、クライアントプリセット、ユーザー認可管理](./docs/assets/screenshots/mcp-oauth.webp)

<details>
<summary><strong>その他の画面スクリーンショット：リクエストログ・モデル別 3 帳簿利用分析</strong></summary>

#### リクエストログと多軸フィルタ

![リクエストログ：モデル/ツール種別フィルタ、処理時間内訳、3 帳簿課金](./docs/assets/screenshots/request-logs.webp)

#### モデル別利用量・キャッシュ率・3 帳簿分析

![モデル別利用量：リクエスト数、Prompt Cache ヒット率、カタログ/請求/原価の 3 帳簿を可視化](./docs/assets/screenshots/model-usage.webp)

</details>

## 5 分クイックスタート

### 方法 1：Docker Compose（自ホスト推奨）

Docker と Docker Compose（v2.20+）が必要です：

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
docker compose -f docker/compose/quickstart.yml up --build
```

起動後、Proxy は `http://localhost:8787`、Admin コンソールは `http://localhost:8789` で利用できます（ローカル初期アカウント：**`admin` / `changeme`**）。

### 方法 2：Cloudflare Workers + D1（ローカル実行・エッジデプロイ）

**Node.js 24.x** が必要です。2 つのターミナルで Proxy と Admin を起動します：

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
npm ci
npm run db:migrate

# ターミナル 1 — Proxy (:8787)
npm run dev:proxy

# ターミナル 2 — 管理コンソール (:8789, 初期アカウント admin / admin)
npm run dev:admin
```

Cloudflare へ直接デプロイする場合：

```bash
npx wrangler login
npm run bootstrap:cloudflare
```

**初回セットアップ手順**：管理コンソールにログイン → **Provider** をインポートして API キーを設定 → **Model** をインポート → **Route** を追加（Playground で疎通確認）→ **User と API Key** を発行して最初のリクエストを送信します。`curl` / SDK の詳細は [クイックスタート](https://octafuse.dev/en/docs/quick-start/) と [クライアント接続](https://octafuse.dev/en/docs/guides/clients/) を参照してください。本番運用前に初期パスワードの変更と最小権限の統合キー設定を行ってください。

## ドキュメント

設定とデプロイの手順は [octafuse.dev](https://octafuse.dev/en/docs/) をご覧ください。ソースからの起動方法は[クイックスタート](./docs/users/quickstart.md)、API 仕様・運用・移行の詳細は各バージョンのリポジトリ内ドキュメントに記載しています。

| 目的 | リンク |
|---|---|
| 最初のモデル呼び出しを試す | [クイックスタート](https://octafuse.dev/en/docs/quick-start/) · [SDK / IDE 接続](https://octafuse.dev/en/docs/guides/clients/) |
| 対応プロトコルとマルチモーダル機能 | [対応能力と境界](https://octafuse.dev/en/docs/capabilities/) · [プロバイダー](https://octafuse.dev/en/docs/guides/providers/) · [モデル](https://octafuse.dev/en/docs/guides/models/) |
| ルーティング、ツール、MCP の設定 | [ルーティング](https://octafuse.dev/en/docs/guides/routing/) · [REST ツール](https://octafuse.dev/en/docs/guides/tools/) · [MCP と OAuth](https://octafuse.dev/en/docs/guides/mcp/) |
| ユーザー管理・課金・ログ分析 | [ユーザー](https://octafuse.dev/en/docs/guides/users/) · [課金とクォータ](https://octafuse.dev/en/docs/guides/billing/) · [リクエストログ](https://octafuse.dev/en/docs/guides/request-logs/) · [分析](https://octafuse.dev/en/docs/guides/analytics/) |
| 本番デプロイ・アップグレード・統合 | [デプロイ概要](https://octafuse.dev/en/docs/deploy/overview/) · [アップグレード](https://octafuse.dev/en/docs/deploy/upgrades/) · [システム統合](https://octafuse.dev/en/docs/guides/integration/) |
| コントリビュート・内部 API・マイグレーション | [リポジトリ技術ドキュメント索引](./docs/README.md) · [AGENTS.md](./AGENTS.md) · [octafuse-website](https://github.com/OctaFuse/octafuse-website) |

## コントリビューション・ライセンス

- 参加ガイド・ポリシー：[JOIN_US.md](./JOIN_US.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [SECURITY.md](./SECURITY.md) · [docs/CONVENTIONS.md](./docs/CONVENTIONS.md)
- ライセンス：**GNU Affero General Public License v3.0 (AGPLv3)** — 詳細は [LICENSE](./LICENSE) をご確認ください。
