<div align="center">
  <img src="./docs/assets/brand/octafuse-symbol.svg" alt="OctaFuse" width="64" height="64" />
  <h1>OctaFuse Gateway</h1>
  <p>
    <strong>Agent와 멀티모달 워크로드를 위한 오픈소스 셀프 호스팅 AI 게이트웨이</strong><br />
    다양한 모델 공급자, Agent 도구, 원격 MCP 서버를 하나의 엔드포인트로 통합하며 정교한 라우팅, 3원장 과금, 로그 분석 및 시스템 연동을 제공합니다.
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
    <a href="https://octafuse.dev/en/">공식 웹사이트</a> ·
    <a href="https://octafuse.dev/en/docs/quick-start/">빠른 시작</a> ·
    <a href="https://octafuse.dev/en/catalog/providers/">공급자 카탈로그</a> ·
    <a href="https://octafuse.dev/en/catalog/models/">모델 카탈로그</a> ·
    <a href="https://octafuse.dev/en/catalog/mcp/">MCP 카탈로그</a> ·
    <a href="https://octafuse.dev/en/updates/">릴리스 소식</a>
  </p>

  <p>
    <strong>언어:</strong> <a href="./README.md">中文</a> · <a href="./README.en.md">English</a> · <a href="./README.ja.md">日本語</a> · 한국어
  </p>
</div>

<p align="center">
  <img src="./docs/assets/brand/gateway-flow-ko.svg" width="728" alt="에이전트와 업무 시스템이 OctaFuse를 통해 모델과 도구를 호출합니다. 게이트웨이는 사용자별 사용량을 집계하고 정가, 매입 원가, 사용자 청구액을 따로 기록합니다." />
</p>

> **오픈소스 기여 환영**: 코드, 테스트, 문서, 카탈로그 PR로 참여할 수 있으며 정규/파트타임 핵심 파트너도 모집하고 있습니다. 자세한 내용은 [JOIN_US.md →](./JOIN_US.md)를 참고하세요.

## 추천 대상

| 사용자 유형 | 해결하려는 문제 | OctaFuse 제공 가치 |
|---|---|---|
| **개인 개발자 / 1인 기업(OPC)** | 공식 API, Coding Plan, Token Plan, 자체 모델 엔드포인트가 흩어져 있음 | 공식 카탈로그 원클릭 임포트로 단일 Base URL 통합; Cloudflare Workers + D1 무료 배포 지원 |
| **Agent 및 AI 앱 개발자** | 모델뿐 아니라 웹 검색, 페이지 수집, MCP 도구까지 함께 제공해야 함 | 멀티모달 모델, `/v1/tools/*` REST 도구, 원격 MCP(내장 OAuth 2.0)를 하나의 키와 과금 체계로 통합 |
| **팀 및 AI 플랫폼 운영자** | 테넌트 격리, 비용 정산, 역할별 권한 관리, 장애 자동 전환이 필요함 | 외부 시스템 → 사용자 → API 키 3계층 구조, 3원장·시간대별 요금제, RBAC 감사, Docker + Postgres / MySQL 지원 |

## 핵심 기능

- **다중 프로토콜 및 멀티모달 통합**: OpenAI(Chat / Responses / Images / Audio / Embeddings), Anthropic, Gemini 및 DashScope, MiniMax, Volcengine Ark, ElevenLabs 네이티브 프로토콜과 교차 프로토콜 어댑터를 지원합니다. 공식 카탈로그에서 [공급자](https://octafuse.dev/en/catalog/providers/)와 [모델](https://octafuse.dev/en/catalog/models/)을 동기화하며 환율 자동 변환과 커스텀 공급자용 기하학 아이콘을 제공합니다. [지원 기능 및 범위 →](https://octafuse.dev/en/docs/capabilities/)
- **Agent 도구 및 MCP 집계**: `/v1/tools/*`로 웹 검색·웹 크롤링·딥 서치·AI 탐지를 제공하고, `/mcp`로 원격 Streamable HTTP MCP 서버 집계 및 도구 정의 검수를 지원합니다. 내장 OAuth 2.0 인증 서버와 Claude Code, Cursor, VS Code, Codex 프리셋을 제공합니다. [도구, MCP 및 OAuth 가이드 →](https://octafuse.dev/en/docs/guides/mcp/)
- **정교한 라우팅 및 고가용성**: 요청 엔트리별 독립 라우트 풀에서 **Prompt Cache 친화(`hash_affinity`)**, 가중 랜덤, 우선순위, 라운드로빈 4가지 전략을 지원하며 계층형 장애 조치, 서킷 브레이커, 스티키 바인딩, 공급자/라우트 기본 파라미터를 제공합니다. [라우팅 가이드 →](https://octafuse.dev/en/docs/guides/routing/)
- **3원장 과금 및 멀티 테넌트 거버넌스**: 외부 시스템·사용자·API 키 3계층 격리와 주기적 구독 할당량·영구 충전 잔액 병용을 지원합니다. 모든 호출마다 **카탈로그 가격, 공급 원가, 사용자 청구액**을 분리 기록하며 시간대별 요율, 사용자별 모델 배율, 속도 제한을 적용할 수 있습니다. [과금 및 할당량 가이드 →](https://octafuse.dev/en/docs/guides/billing/)
- **관리 콘솔, RBAC 및 로그 분석**: 실시간 대시보드, 조인 의존성을 제거한 요청 로그, 자동 새로고침 분석 화면, Playground/Simulator 직접 테스트를 제공합니다. 역할 기반 접근 제어(RBAC), 4종의 독립적인 시크릿 평문 조회 권한, 권한 감사 로그를 지원합니다. [시스템 연동 및 로그 →](https://octafuse.dev/en/docs/guides/integration/)

## OctaFuse를 선택하는 이유

| 핵심 기준 | OctaFuse 설계 방향 | 적합한 활용 시나리오 |
|---|---|---|
| **Agent 중심 설계** | 모델 프록시 외에 REST 검색/수집 도구와 원격 MCP + OAuth 2.0 기본 내장 | IDE와 Agent에 단일 엔드포인트로 모델과 도구를 동시 제공 |
| **엣지 + 컨테이너 이중 지원** | Cloudflare Workers + D1과 Docker + Postgres / MySQL을 동일 코드로 지원 | 저비용 서버리스 시작부터 엔터프라이즈 자체 구축까지 대응 |
| **3원장 및 시간대별 요금** | 카탈로그 단가, 실제 원가, 사용자 과금을 분리 추적하고 요일/시간대 배율 지원 | 사내 비용 배분, 원가 투명화 및 외부 과금 서비스 운영 |
| **공식 웹사이트 카탈로그 연동** | 공급자·모델·원격 MCP 템플릿을 [`catalog/`](./catalog/README.md)에서 통합 관리하고 `octafuse.dev`로 자동 동기화하여 게이트웨이 재배포 없이 즉시 반영 | 신규 모델, 리전별 엔드포인트 및 원격 MCP 프리셋을 빠르게 반영 |

## 관리 콘솔 미리보기

### 라우팅 토폴로지 및 다중 프로토콜 엔드포인트

![OctaFuse 라우팅 토폴로지 및 다중 프로토콜 엔트리 개요](./docs/assets/screenshots/routes-overview.webp)

### 실시간 대시보드: 트래픽, 성공률, 지연 시간, 비용

![대시보드: 추세 분석, 지연 시간 분위수, 캐시 적중률 및 오류 분석](./docs/assets/screenshots/dashboard.webp)

### MCP 집계 및 내장 OAuth 2.0 인증

![MCP 및 OAuth 2.0: 내장 인증 서버, 클라이언트 프리셋, 사용자 권한 관리](./docs/assets/screenshots/mcp-oauth.webp)

<details>
<summary><strong>추가 스크린샷 보기: 요청 로그 및 모델별 3원장 사용량 분석</strong></summary>

#### 디커플링 요청 로그 및 다차원 필터

![요청 로그: 모델/도구 유형 필터, 소요 시간 분석 및 3원장 과금 상세](./docs/assets/screenshots/request-logs.webp)

#### 모델별 사용량·캐시 적중률·3원장 분석

![모델별 사용량 분석: 모델별 요청 수, Prompt Cache 적중률 및 3원장 비용 비교](./docs/assets/screenshots/model-usage.webp)

</details>

## 5분 빠른 시작

### 방법 1: Docker Compose 원클릭 실행 (셀프 호스팅 권장)

Docker 및 Docker Compose(v2.20+)가 필요합니다:

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
docker compose -f docker/compose/quickstart.yml up --build
```

실행 후 Proxy는 `http://localhost:8787`, Admin 콘솔은 `http://localhost:8789`에서 접속할 수 있습니다(로컬 기본 계정: **`admin` / `changeme`**).

### 방법 2: Cloudflare Workers + D1 로컬 실행 및 배포

**Node.js 24.x**가 필요하며 두 터미널에서 Proxy와 Admin을 실행합니다:

```bash
git clone --depth 1 https://github.com/OctaFuse/octafuse-gateway.git
cd octafuse-gateway
npm ci
npm run db:migrate

# 터미널 1 — Proxy (:8787)
npm run dev:proxy

# 터미널 2 — 관리 콘솔 (:8789, 기본 계정 admin / admin)
npm run dev:admin
```

Cloudflare로 바로 배포하려면:

```bash
npx wrangler login
npm run bootstrap:cloudflare
```

**첫 호출 흐름**: Admin 로그인 → **Provider** 임포트 및 API 키 입력 → **Model** 임포트 → **Route** 추가(Playground로 연결 테스트) → **User 및 API Key** 생성 후 첫 요청 전송. 자세한 `curl` 및 SDK 예제는 [빠른 시작](https://octafuse.dev/en/docs/quick-start/)과 [클라이언트 연동](https://octafuse.dev/en/docs/guides/clients/)을 참고하세요. 운영 환경 배포 전 기본 비밀번호를 변경하고 최소 권한 통합 키를 발급하시기 바랍니다.

## 문서 안내

설정과 배포 방법은 [octafuse.dev](https://octafuse.dev/en/docs/)에서 확인하세요. 소스에서 실행하려면 [빠른 시작](./docs/users/quickstart.md)을 참고하세요. API 명세, 운영 및 마이그레이션 절차는 각 버전의 저장소 문서에 있습니다.

| 목적 | 링크 |
|---|---|
| 첫 모델 호출 완료하기 | [빠른 시작](https://octafuse.dev/en/docs/quick-start/) · [SDK 및 IDE 연동](https://octafuse.dev/en/docs/guides/clients/) |
| 지원 프로토콜 및 멀티모달 범위 확인 | [지원 기능 및 범위](https://octafuse.dev/en/docs/capabilities/) · [공급자](https://octafuse.dev/en/docs/guides/providers/) · [모델](https://octafuse.dev/en/docs/guides/models/) |
| 라우팅, 도구, MCP 및 OAuth 설정 | [라우팅](https://octafuse.dev/en/docs/guides/routing/) · [REST 도구](https://octafuse.dev/en/docs/guides/tools/) · [MCP 및 OAuth](https://octafuse.dev/en/docs/guides/mcp/) |
| 사용자, 할당량, 로그 및 분석 관리 | [사용자](https://octafuse.dev/en/docs/guides/users/) · [과금 및 할당량](https://octafuse.dev/en/docs/guides/billing/) · [요청 로그](https://octafuse.dev/en/docs/guides/request-logs/) · [분석](https://octafuse.dev/en/docs/guides/analytics/) |
| 운영 배포, 업그레이드 및 시스템 연동 | [배포 개요](https://octafuse.dev/en/docs/deploy/overview/) · [업그레이드](https://octafuse.dev/en/docs/deploy/upgrades/) · [시스템 연동](https://octafuse.dev/en/docs/guides/integration/) |
| 기여, 내부 API, 마이그레이션, 카탈로그 PR | [저장소 기술 문서 색인](./docs/README.md) · [AGENTS.md](./AGENTS.md) · [octafuse-website](https://github.com/OctaFuse/octafuse-website) |

## 기여 및 라이선스

- 커뮤니티 및 협업 안내: [JOIN_US.md](./JOIN_US.md) · [CONTRIBUTING.md](./CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) · [SECURITY.md](./SECURITY.md) · [docs/CONVENTIONS.md](./docs/CONVENTIONS.md)
- 라이선스: **GNU Affero General Public License v3.0 (AGPLv3)** — 자세한 내용은 [LICENSE](./LICENSE)를 참고하세요.
