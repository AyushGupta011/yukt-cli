# Yukt Architecture

Yukt is a pnpm TypeScript monorepo structured into layered packages beneath the `apps/cli` entrypoint (`yukt`).

## System Overview

```mermaid
flowchart TD
  CLI["apps/cli (yukt)\ninteractive | run --json | eval | provider | policy"] --> Config["@yukt/config\n~/.yukt config & credentials.json"]
  CLI --> Boot["Bootstrap & Router\n@yukt/models + @yukt/mcp"]
  CLI --> Storage["@yukt/storage\nSQLite checkpoints, sessions, traces"]
  Boot --> Models["ModelRouter\nPrimary + fallback chain + retry transport"]
  Models --> Providers["Providers\nOpenAI, Anthropic, Gemini, Groq, NVIDIA, Ollama, OpenAI-Compatible"]
  CLI --> Runtime["@yukt/core AgentRuntime\nLoop + BudgetEnforcer + AbortController + Undo snapshots"]
  Runtime --> Context["@yukt/context\njs-tiktoken meter + tool clearing + pair-safe compaction"]
  Runtime --> Gateway["@yukt/tools ToolGateway\nPolicyEngine + zod JSON Schema + MCP bridge"]
  Gateway --> Safety["@yukt/safety\nPathGuard + Sensitive files + Command parser + OutputSafetyFilter + Injection taint"]
  Gateway --> BuiltinTools["Built-in Tools\nread/write/edit/delete, glob, search_code, bash (optional Docker sandbox), web_fetch (SSRF), todo"]
  CLI --> TUI["@yukt/tui\nInk UI, DiffViewer, Todo panel, Token/Cost meter"]
```

## Package Layers

| Package | Responsibility |
|---------|----------------|
| `@yukt/shared` | Core message/tool/provider/event types, `EventBus`, `crypto.randomUUID` helpers |
| `@yukt/config` | `~/.yukt/config.json`, `credentials.json` (`${ENV_VAR}` expansion, POSIX `0600`), model pricing table |
| `@yukt/storage` | Better-SQLite3 persistence (`sessions`, `messages`, `tool_calls`, `runs`), stats aggregation, `~/.yukt/logs/<sessionId>.jsonl` trace logger |
| `@yukt/safety` | Canonical `resolveWorkspacePath` / `isSensitivePath`, `BudgetEnforcer` (steps/toolCalls/tokens/cost/time), `CommandClassifier`, `CommandSegmentParser`, `SecretDetector` / `OutputSafetyFilter`, `PromptInjectionDetector` & untrusted content wrapping |
| `@yukt/models` | Shared HTTP transport (`fetchWithRetry` transient-only retries + `Retry-After` + `AbortSignal`), OpenAI/Anthropic/Gemini/Groq/NVIDIA/Ollama/OpenAI-Compatible providers, `ModelRouter` fallback chain, `FakeModel` |
| `@yukt/context` | `js-tiktoken` token meter, workspace scanner + `.gitignore` negation parser, pair-safe compaction (tool output clearing + summary model) |
| `@yukt/tools` | Zod-validated tool registry, `PolicyEngine` (`.yukt/policy.yaml` + `~/.yukt/policy.yaml`), `ToolGateway` (truncation, injection taint tracking, approval UI/mode handling), `McpClientManager`, Docker `--sandbox` runner, SSRF-guarded `web_fetch`, `todo` store |
| `@yukt/core` | `AgentRuntime` bounded tool loop, cooperative cancellation (`SIGINT`/Esc), idempotent resume skipping completed calls, git shadow-commit/stash snapshots (`/undo`, `/diff`), tool-call/result pairing |
| `@yukt/agents` | Minimal `Supervisor` orchestrating `AgentRuntime` cleanly |
| `@yukt/tui` | Ink interactive TUI with stable tool-call status rows, diff/approval prompts, live token/cost/mode status bar, todo sidebar, `/compact`, `/undo`, `/diff`, `/sessions`, `/models` |
| `apps/cli` | `yukt` CLI binary (`interactive`, one-shot, `run --json`, `provider`, `models`, `sessions`, `stats`, `policy check`, `eval run`, `eval matrix`) |

## Execution Lifecycle

1. **Bootstrap:** CLI loads `~/.yukt/config.json` and expands `${ENV_VAR}` references in memory from `~/.yukt/credentials.json` without auto-loading untrusted project `.env` files.
2. **Pre-Run Safety:** `AgentRuntime` sets up an `AbortController` (wired to `SIGINT`/Esc), `BudgetEnforcer`, session SQLite checkpointing, and creates a non-destructive git snapshot before the first mutating file or shell tool call.
3. **Model Call & Transport:** `ContextBuilder` builds the separated system prompt and pair-safe compacted history using `js-tiktoken`. `ModelRouter` calls the primary provider via shared transient-only retry transport, falling back cleanly if configured.
4. **Tool Execution Gate:** Every tool call is validated by `PolicyEngine` (`allow` / `ask` / `deny` + command segment inspection), scoped to workspace paths (`realpath` + `path.relative`), scrubbed for child env vars (`execute_command`), truncated to `maxOutputBytes`, redacted via `OutputSafetyFilter`, and wrapped in untrusted delimiters if reading files, web content, commands, or MCP outputs.
5. **Audit & Traceability:** Every LLM call, tool execution, policy decision, budget limit event, retry, and fallback is written with secrets redacted to `~/.yukt/logs/<sessionId>.jsonl` and aggregated in SQLite for `yukt stats` and `yukt --resume`.
