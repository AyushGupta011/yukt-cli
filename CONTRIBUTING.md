# Contributing to Yukt CLI

Thank you for helping harden and extend Yukt!

## Prerequisites

- **Node.js** `>= 20.0.0`
- **pnpm** `>= 9.0.0` (the repository strictly enforces `pnpm` only; do not generate `package-lock.json`)

## Development Setup

```bash
git clone <repo-url>
cd yukt-cli
pnpm install --frozen-lockfile
pnpm build
```

## Verification Checks

Before opening a pull request, ensure all CI gates pass locally:

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm build
pnpm typecheck
pnpm audit --prod --audit-level=high
pnpm test
pnpm test:security
pnpm test:e2e
node apps/cli/dist/index.js eval run --suite evals/tasks --compare evals/baseline.json
pnpm test:pack
```

### Linux CI Reproduction in Docker (Node 20 & Node 22)

When developing on Windows or macOS, reproduce the `ubuntu-latest` CI legs cleanly in Docker without sharing host `node_modules`:

```bash
for node_img in node:20 node:22; do
  docker run --rm -v "$PWD:/src:ro" "$node_img" bash -lc '
    set -euo pipefail
    git clone /src /work && cd /work
    corepack enable
    pnpm install --frozen-lockfile
    pnpm lint
    pnpm build
    pnpm typecheck
    pnpm audit --prod --audit-level=high
    pnpm test
    pnpm test:security
    pnpm test:e2e
    node apps/cli/dist/index.js eval run --suite evals/tasks --compare evals/baseline.json
    pnpm test:pack
  '
done
```

## Coding & Safety Standards

- **Strict TypeScript:** Avoid `any`, `@ts-ignore`, and lint rule suppressions.
- **Cross-platform paths & shells:** Use `path.resolve`, `path.relative`, and OS-agnostic Node APIs; avoid assuming POSIX `sh`/`grep` on Windows.
- **No secret leakage:** Never log raw API keys, place keys in query parameters, or auto-load workspace `.env` files.
- **Tests required:** Every bug fix needs a regression test; security boundary changes require tests under `tests/security/`, and runtime loop changes require `AgentRuntime` + `FakeModel` integration tests under `tests/integration/`.
- **Conventional Commits:** Prefix commits with `fix:`, `feat:`, `test:`, `refactor:`, `chore:`, `ci:`, or `docs:`.
