# Changelog

All notable changes to **Yukt CLI** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-11

### Security & Safety
- Consolidated canonical path traversal and symlink guard (`resolveWorkspacePath`, `isSensitivePath`) enforcing workspace boundaries and blocking sensitive files (`.env*`, `*.pem`, `id_rsa*`, `credentials.json`, `~/.ssh`, `~/.yukt`, `~/.aws`) across read, write, list, search, and shell arguments.
- Rebuilt `PolicyEngine` with `.yukt/policy.yaml` and `~/.yukt/policy.yaml` rules (`allow` / `ask` / `deny`), AST-like command segment parsing (`;`, `&&`, `||`, `|`, `&`, `$()`, backticks, wrappers), interactive session/once approval prompts, and safe `ask`-by-default mode.
- Added strict allowlist environment variable scrubbing for child processes (`execute_command`), removed project `.env` auto-loading, and wired `SecretDetector` + `OutputSafetyFilter` across tool outputs, TUI output, and JSONL logs.
- Added SSRF-hardened `web_fetch` tool, untrusted content delimiter wrapping, and prompt-injection taint locks blocking automatic approval of privileged tools.
- Added optional `--sandbox` Docker isolation for `execute_command` (fail-closed, `--network=none`, dropped capabilities, resource limits, non-root user).

### Core Runtime & Providers
- Wired `BudgetEnforcer` into `AgentRuntime` (max steps, tool calls, tokens, USD cost, and runtime budgets).
- Implemented cooperative cancellation via `AbortController` (`SIGINT` / Esc) with orphaned tool-call repair and clean exit code `130`.
- Unified HTTP retry transport (transient errors only: `429`, `5xx`, network resets, timeouts, `Retry-After`, jitter, abort signal awareness) and `ModelRouter` fallback chain with recorded reasons.
- Fixed Gemini (`x-goog-api-key` header, `functionResponse`), Anthropic (grouped `tool_result` blocks), and OpenAI-compatible streaming tool-call argument assembly.
- Registered `openai-compatible` and `nvidia` providers and fixed capability flattening for custom baseURLs.
- Implemented `js-tiktoken` token counting, single-source message history, pair-safe compaction (tool-output clearing + summary model), `.gitignore` negation support, and `/compact`.

### Persistence, CLI & Evals
- Wired SQLite session storage (`@yukt/storage`) with per-step checkpoints, idempotent `yukt --resume`, `yukt sessions`, `yukt stats`, and `~/.yukt/logs/<sessionId>.jsonl` observability traces.
- Replaced destructive `/undo` with non-destructive shadow git snapshots (`/undo`, `/diff`) and non-git backups.
- Added per-model USD cost tracking (`pricing`), structured `todo` tool + TUI view, and `@modelcontextprotocol/sdk` MCP stdio client integration.
- Added CLI subcommands: `yukt provider add|list|remove|test`, `yukt models`, `yukt policy check`, `yukt run "<task>" --json`, `yukt eval run`, and `yukt eval matrix`.
- Built deterministic YAML evaluation harness (`evals/tasks` with 22 tasks, 9 graders, multi-trial metrics, provider matrix, and baseline regression gate in CI).
