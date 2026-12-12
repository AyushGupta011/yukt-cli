# Yukt CLI

**Safety-first, multi-provider, measurable terminal coding agent built in TypeScript.**

![Yukt CLI Demo](https://placehold.co/960x480/0f172a/e2e8f0?text=Yukt+CLI+Demo+GIF+Placeholder)

Yukt is a terminal coding intelligence CLI featuring a bounded tool loop, declarative YAML permission policies, workspace & shell sandboxing, SQLite session persistence with safe `/undo`, context compaction, MCP tool integration, and a built-in deterministic evaluation harness.

---

## Features

- **Bounded Agent Runtime:** Configurable caps for steps (`maxSteps`), tool calls, tokens, USD cost (`maxCostUsd`), and wall time, plus cooperative `SIGINT`/`Esc` cancellation without orphaned tool calls (exit `130`).
- **Defense-in-Depth Safety:** Canonical `realpath` + `path.relative` workspace isolation, sensitive file blocking (`.env*`, `*.pem`, `id_rsa*`, `credentials.json`, `~/.ssh`, `~/.yukt`), AST-like shell command segment/wrapper/redirect parsing, allowlist child-env scrubbing, SSRF-hardened `web_fetch`, secret redaction (`OutputSafetyFilter`), untrusted-content wrapping with prompt-injection taint locks, and optional `--sandbox` Docker isolation.
- **Policy Control (`policy.yaml`):** Schema-validated project (`.yukt/policy.yaml`) and user (`~/.yukt/policy.yaml`) `allow | ask | deny` rules with interactive *once / session / deny* approvals and `yukt policy check`.
- **Multi-Provider + Local Free Inference:** OpenAI, Anthropic, Google Gemini (`x-goog-api-key` header), Groq, NVIDIA NIM, Ollama (local/free), and any custom OpenAI-compatible `baseURL`, with transient-only HTTP retries, `ModelRouter` fallback chains, and per-model USD cost tracking.
- **Persistence, Traces & Safe Undo:** SQLite checkpoints (`~/.yukt/sessions.db`), idempotent `yukt --resume`, non-destructive shadow git snapshots (`/undo`, `/diff`), and redacted JSONL session traces (`~/.yukt/logs/<sessionId>.jsonl`, `yukt stats`).
- **Headless & MCP:** `yukt run "<task>" --json` for automation and `@modelcontextprotocol/sdk` stdio MCP server integration.
- **Built-in Eval Harness:** YAML tasks + temp repo fixtures, 11 graders (`tests_pass`, `file_contains`, `file_unchanged`, `tool_sequence`, `tool_not_used`, `max_steps`, `max_cost`, `max_provider_calls`, `no_leaked_secrets`, `regex`, `llm_judge`), multi-trial stats (`max` latency for `< 20` trials, `p95` for `>= 20`), provider comparison matrix, and CI `--compare` regression gates.

---

## Installation & Quickstart

### Run with `npx` or Install Globally (`npm`)

```bash
# Run directly with npx (Node >= 20.19 or 22.13+ required)
npx yukt-cli --help

# Or install globally
npm install -g yukt-cli
yukt --version
```

### Free Local Quickstart with Ollama (Zero API Cost)

```bash
# 1. Start Ollama locally (https://ollama.com) and pull a coding model
ollama pull qwen2.5-coder:7b

# 2. Launch Yukt in local/free mode (no API keys required; $0 cost)
yukt --free
```

### Bring Your Own API Key (BYOK)

Prefer `${ENV_VAR}` references so raw secrets are never saved to disk:

```bash
# Export your provider key in your shell
export GROQ_API_KEY="gsk_..."

# Register provider referencing the environment variable
yukt provider add --type groq --id groq --api-key-env GROQ_API_KEY

# Or add any OpenAI-compatible endpoint
yukt provider add --type openai-compatible --id openrouter --base-url https://openrouter.ai/api/v1 --api-key-env OPENROUTER_API_KEY

# Verify connectivity & list models
yukt provider test groq
yukt models
```

---

## Usage Overview

```bash
# Interactive TUI
yukt
yukt --mode ask                 # Prompt on every mutating tool/command
yukt --sandbox                  # Isolate execute_command inside Docker (--network=none)
yukt --resume                   # Resume latest session idempotently

# Non-interactive headless automation (--trust required if workspace has .yukt/config.json)
yukt run "Fix failing test in src/math.ts" --yes --max-steps 8 --max-cost 0.25 --json
yukt run "Refactor helper" --trust --yes --json

# Inspect policy decision, sessions, and telemetry stats
yukt policy check "npm test && git push origin main"
yukt sessions
yukt stats

# Run evaluation suite & baseline regression gate (fake defaults to trials=1)
yukt eval run --suite evals/tasks --compare evals/baseline.json
yukt eval matrix --providers openai/gpt-4o-mini,groq/llama-3.3-70b-versatile --trials 3
```

---

## Architecture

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

For package-level details, see [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md).

---

## Safety Model

Yukt defaults to **`ask`** (or explicit interactive approval depending on `--mode`), restricts file access to the canonical workspace root (`realpath` + `path.relative`), blocks sensitive credential files (`.env*`, `*.pem`, `id_rsa*`, `credentials.json`, `~/.ssh`, `~/.yukt`), parses shell command chains/subshells/redirections per segment, caps glob pattern length/brace depth, scrubs child environment variables to an explicit allowlist, enforces a SHA-256 project trust boundary on `.yukt/config.json` (`--trust` in headless mode) while restricting `.yukt/policy.yaml` to tightening-only rules, wraps untrusted outputs with taint locks, and redacts secrets before logs, traces, SQLite persistence, or prompts are emitted.

**Project Config Trust & `--trust` (Fail-Closed Headless Mode):** Repository-local `.yukt/config.json` files can register MCP servers or provider `baseUrl` endpoints, so Yukt treats every repository config as untrusted by default.
- **Interactive mode (`yukt`):** Prompts once with the path to `.yukt/config.json` (`[y/N]`) and stores its SHA-256 hash in `~/.yukt/trusted-projects.json`. If `.yukt/config.json` changes later, Yukt invalidates trust and re-prompts before loading project providers or MCP servers.
- **Headless mode (`yukt run`) — fail-closed:** When a directory contains an untrusted or modified `.yukt/config.json`, `yukt run` fails closed with an explicit error and refuses to start project MCP servers or contact project `baseUrl` endpoints unless you review the file and pass `--trust`.
- **Tighten-only `.yukt/policy.yaml`:** Project policy rules can restrict permissions (`allow -> ask -> deny`), never loosen user or built-in safety rules.

**Cost & Step Budget Granularity:** Step/iteration budgets (`maxSteps`) check before every provider request, ensuring zero additional LLM requests occur once the limit is reached. Dollar budgets (`maxCostUsd`) are enforced before each model request and evaluated immediately after token usage for a turn arrives, so final session cost may slightly exceed `maxCostUsd` by at most one in-flight completion turn before halting with status `budget_exceeded`.

Read the complete threat model, dependency audit status (**0 known vulnerabilities in production dependencies**; **0 known vulnerabilities** in full dev+prod `pnpm audit`), and credential storage tradeoffs in [docs/SECURITY.md](./docs/SECURITY.md), and the resolved Phase 0 audit in [docs/AUDIT.md](./docs/AUDIT.md).

---

## Evaluation Results

### Deterministic Harness Tests (`FakeModel`)

Measured on the built-in 22-task suite ([evals/tasks](./evals/tasks)) with scripted deterministic `FakeModel` (`trials=1` default for `fake`, baseline stored in [evals/baseline.json](./evals/baseline.json)). These tests verify tool routing, safety policies, secret redaction in JSONL/SQLite artifacts, budgets, abort handling, and harness plumbing (`llm_judge` runs as a **plumbing check** under `fake` using scripted verdicts):

| Suite | Provider | Trials / Task | Passed | Pass Rate | Avg Steps | Avg Simulated Cost | Max Latency | Gate Thresholds |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `evals/tasks` | `fake` (`FakeModel`) | 1 | 22 / 22 | 100.0% | 2.45 | `$0.000350` | 988 ms | Pass drop `<= 5%`, Cost rise `<= 20%` |

### Real-Model Results (To Be Populated)

Run `yukt eval matrix --suite evals/tasks --providers <provider/model,...> --trials 3` with live API keys or local Ollama to populate empirical model quality numbers (for real providers, outcome graders are primary; non-safety `tool_sequence` checks are informational):

| Provider / Model | Trials / Task | Passed | Pass Rate | Avg Steps | Avg Cost ($) | Latency (`max` / `p95`) | Notes |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `ollama/qwen2.5-coder:7b` | TBD | — | — | — | `$0.000000` | — | Pending live local run |
| `groq/llama-3.3-70b-versatile` | TBD | — | — | — | — | — | Pending live API run |
| `openai/gpt-4o-mini` | TBD | — | — | — | — | — | Pending live API run |
| `anthropic/claude-3-5-sonnet` | TBD | — | — | — | — | — | Pending live API run |

---

## Supported Providers

| Provider Type | Key / Endpoint Env Var | Notes |
| :--- | :--- | :--- |
| `ollama` | `OLLAMA_URL` (default `http://localhost:11434/v1`) | Free local inference |
| `openai` | `OPENAI_API_KEY` | GPT-4o / o-series / GPT-4.1 |
| `anthropic` | `ANTHROPIC_API_KEY` | Grouped `tool_result` content blocks |
| `gemini` | `GEMINI_API_KEY` | Header-only `x-goog-api-key` auth |
| `groq` | `GROQ_API_KEY` | Fast Llama / Mixtral inference |
| `nvidia` | `NVIDIA_API_KEY` | NVIDIA NIM OpenAI-compatible models |
| `openai-compatible` | Custom via `--base-url` | OpenRouter, vLLM, LM Studio, Together, etc. |

---

## Known Limitations

- **OS Process Isolation Requires `--sandbox`:** Running `execute_command` without `--sandbox` executes approved binaries under your OS user permissions; enable `--sandbox` (Docker) for untrusted repositories.
- **Plaintext Credentials on Windows:** `~/.yukt/credentials.json` uses POSIX `0600` on Linux/macOS, which has no direct equivalent on Windows NTFS ACLs — prefer `--api-key-env VAR_NAME` (`${ENV_VAR}` references).
- **Per-Turn Cost Budget Granularity:** `maxCostUsd` stops execution as soon as accumulated turn cost reaches or exceeds the threshold; an active turn cannot be billed mid-stream, so total cost can overshoot by up to one completion turn.
- **No Built-In AST Repo Map:** Context selection uses `@yukt/context` workspace scanning, relevance ranking, and `.gitignore` negation filtering rather than AST symbol indexing.
- **Fake Harness Evals Are Plumbing Checks Only:** Deterministic `evals/tasks` runs under `fake` validate agent loop mechanics, redaction, budgets, and safety gates using scripted tool calls — real coding capability must be measured separately via `yukt eval matrix` against live models.

---

## Development

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:security
pnpm test:e2e
```

See [CONTRIBUTING.md](./CONTRIBUTING.md), [CHANGELOG.md](./CHANGELOG.md), and [LICENSE](./LICENSE).
