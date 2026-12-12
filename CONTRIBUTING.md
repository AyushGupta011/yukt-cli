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

Before opening a pull request, ensure all checks pass locally:

```bash
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:security
pnpm test:e2e
node apps/cli/dist/index.js eval run --suite evals/tasks --trials 2 --compare evals/baseline.json
```

## Coding & Safety Standards

- **Strict TypeScript:** Avoid `any`, `@ts-ignore`, and lint rule suppressions.
- **Cross-platform paths & shells:** Use `path.resolve`, `path.relative`, and OS-agnostic Node APIs; avoid assuming POSIX `sh`/`grep` on Windows.
- **No secret leakage:** Never log raw API keys, place keys in query parameters, or auto-load workspace `.env` files.
- **Tests required:** Every bug fix needs a regression test; security boundary changes require tests under `tests/security/`, and runtime loop changes require `AgentRuntime` + `FakeModel` integration tests under `tests/integration/`.
- **Conventional Commits:** Prefix commits with `fix:`, `feat:`, `test:`, `refactor:`, `chore:`, `ci:`, or `docs:`.
