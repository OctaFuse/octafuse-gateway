# Contributing to Octafuse Gateway

Thanks for your interest in improving this project.

## License and CLA

This repository is licensed under the **GNU Affero General Public License v3.0** — see [LICENSE](./LICENSE).

**By contributing** (including pull requests, issues with proposed code or text you intend to be merged, or other material you submit for inclusion in the project), you agree that:

1. Your contribution is licensed under **AGPL-3.0** in accordance with the terms of that license; and
2. You grant the project maintainers a **perpetual, worldwide, non-exclusive** license to use, modify, and redistribute your contribution **under other terms as well**, including a **commercial / proprietary license**, without additional compensation from the maintainers.

The second point is intended to keep a path open for a future **“community AGPL + optional commercial license”** model. If the project later decides to remain AGPL-only, this paragraph can be narrowed or removed in a single policy update.

## How to contribute

- **Bugs & features**: open an issue using the templates in [`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE/) when possible.
- **Pull requests**: use [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md); target **`develop`** unless a maintainer asks for another base branch; keep changes focused; match existing style (TypeScript formatting, commit messages).
- **Static catalog presets (`catalog/`)**: provider templates (`providers.json`), model templates (`models/*.json`), provider-model mappings (`provider-models/*.json`), vendors (`vendors.json`), and remote Streamable HTTP MCP presets (`mcp-servers.json`) live in [`catalog/`](./catalog/README.md). Follow the same PR rule — always target **`develop`** and run `npm run check:catalog` locally before opening the PR. Once merged into `develop`, `.github/workflows/sync-catalog.yml` automatically syncs `catalog/` to `octafuse-website` (without triggering a Gateway release).
- **Docs & SQL**: follow the conventions described in [docs/README.md](./docs/README.md), the **documentation boundary & secret-hygiene rules** in [docs/CONVENTIONS.md](./docs/CONVENTIONS.md), and migration notes in the repository.

## Code of conduct

All participants are expected to follow the [Contributor Covenant Code of Conduct](./CODE_OF_CONDUCT.md).

## Releases (maintainers)

The root package and all workspaces share one version through the [Changesets fixed group](./.changeset/config.json).

- Contributors normally target **`develop`**. For user-visible changes, add or update **`## Unreleased`** at the top of root **`CHANGELOG.md`**. Do **not** add `.changeset/*.md` in feature PRs; maintainers generate that file only when preparing a release.
- Maintainers merge release-ready **`develop`** (or a temporary `release/X.Y.Z` branch) into **`main`**. GitHub Actions then opens a **Version Packages** PR; review and merge it.
- The next **`main`** run pushes **`vX.Y.Z`** tags (`npx changeset tag`), which triggers **Docker images** and a **GitHub Release** with image digests.
- Temporary environment deployments should be built from `develop` or an immutable commit SHA, without merging unreleased code into `main`.

Full runbook: **[docs/maintainers/release-versioning.md](./docs/maintainers/release-versioning.md)** · **[`.changeset/README.md`](./.changeset/README.md)**.

## Development

See the root [README.md](./README.md) for install, `npm` scripts, and Docker-based workflows. Run relevant smoke tests (for example `npm run test:gateway:postgres-smoke`) before submitting substantial changes when applicable.

Run `npm run typecheck:admin` locally when changing `packages/core`, `packages/proxy`, `packages/admin`, `Dockerfile*`, or `docker/**`. The full `npm run typecheck` includes this check. The [Docker Compose workflow](./.github/workflows/docker-compose-smoke.yml) also runs unit tests, Admin lint, Proxy bundle checks, and a Node.js + Postgres smoke test.
