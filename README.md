<p align="center">
  <strong>Yukt</strong><br />
  <sub>Safety-first, multi-provider, measurable terminal coding agent built in TypeScript.</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/yukt-cli"><img src="https://img.shields.io/npm/v/yukt-cli?color=06b6d4&label=npm" alt="npm version" /></a>
  <a href="https://github.com/AyushGupta011/yukt-cli/actions/workflows/ci.yml"><img src="https://github.com/AyushGupta011/yukt-cli/actions/workflows/ci.yml/badge.svg" alt="CI status" /></a>
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178c6" alt="TypeScript" />
  <img src="https://img.shields.io/badge/node-%3E%3D20.19%20%7C%20%3E%3D22.13-22c55e" alt="Node.js requirement" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#installation">Installation</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#cli-reference">CLI Reference</a> ·
  <a href="#interactive-tui">Interactive TUI</a> ·
  <a href="#safety-model">Safety</a> ·
  <a href="#evaluations">Evaluations</a> ·
  <a href="#architecture">Architecture</a>
</p>

<p align="center">
  <img src="./apps/cli/assets/yukt-cli-demo.png" alt="Yukt CLI" width="820" />
</p>

**Yukt** is an autonomous terminal coding agent built in TypeScript. It combines a fast interactive TUI, declarative YAML security policies, workspace and shell sandboxing, SQLite checkpoints with non-destructive `/undo`, context compaction, stdio MCP tool integration, and a built-in evaluation harness.

---

## Highlights

- **Multi-Provider & Local-First:** Works out of the box with OpenAI, Anthropic, Google Gemini, Groq, NVIDIA NIM, free local Ollama (`yukt --free`), or any OpenAI-compatible `baseURL`, with automatic failover chains and per-model cost tracking.
- **Defense-in-Depth Security:** Canonical `realpath` workspace confinement, sensitive-file guards (`.env*`, `*.pem`, `id_rsa*`, `credentials.json`, `~/.ssh`, `~/.yukt`), AST-like shell command parsing, allowlist child-env scrubbing, SSRF-hardened `web_fetch`, secret redaction, prompt-injection taint locks, and optional `--sandbox` Docker isolation.
- **Declarative Policy & Trust Boundaries:** Tighten-only `.yukt/policy.yaml` (`allow | ask | deny`) rules, SHA-256 repository trust verification for `.yukt/config.json`, and fail-closed `--trust` enforcement for CI automation.
- **Checkpoints, Traces & Safe Undo:** SQLite session persistence (`~/.yukt/sessions.db`), idempotent `yukt --resume`, non-destructive shadow git snapshots (`/diff`, `/undo`), and redacted JSONL session traces (`~/.yukt/logs/<sessionId>.jsonl`).
- **Bounded Agent Runtime:** Parallel read-only tool batching, per-task iteration caps (40 interactive / 25 headless) with interactive continuation prompts, active wall-time tracking, and cumulative session USD cost caps.
- **Built-In Eval & Regression Gate:** Deterministic YAML task suite with 11 graders, multi-trial statistics, cross-provider comparison matrices (`yukt eval matrix`), and CI baseline gates (`yukt eval run --compare`).

---

## Installation

> Requires **Node.js** `>= 20.19.0` or `>= 22.13.0`. Optional: [Docker](https://www.docker.com/) for `--sandbox` isolation, [Ollama](https://ollama.com/) for free local models.

```bash
# Install globally (recommended)
npm install -g yukt-cli

# Or run directly without installing
npx yukt-cli --help
```

Verify installation:

```bash
yukt --version
```

---

## Quick Start

### 1. Free Local Mode (Ollama — Zero API Cost)

```bash
ollama pull qwen2.5-coder:7b
yukt --free
```

### 2. Interactive Setup inside the TUI

Start `yukt` in any project directory and run `/connect` to pick a provider (`Groq`, `Google Gemini`, `OpenAI`, `Anthropic`, `NVIDIA NIM`, or `Ollama`) and paste your key or `${ENV_VAR}` reference:

```bash
cd your-project
yukt
```

Inside the prompt box, key inputs after `/connect <provider> ` are masked automatically, and `${ENV_VAR}` references keep secrets out of `~/.yukt/credentials.json`.

### 3. CLI / Environment Variable Setup (Headless & CI Friendly)

Prefer `${ENV_VAR}` references so plaintext API keys are never written to disk:

```bash
export GROQ_API_KEY="gsk_..."
yukt provider add --type groq --id groq --api-key-env GROQ_API_KEY

# Or any OpenAI-compatible endpoint (OpenRouter, vLLM, LM Studio, Together, etc.)
yukt provider add \
  --type openai-compatible \
  --id openrouter \
  --base-url https://openrouter.ai/api/v1 \
  --api-key-env OPENROUTER_API_KEY

# Test connectivity and inspect available models
yukt provider test groq
yukt models
```

---

## CLI Reference

### Interactive & One-Shot Mode

```bash
yukt                              # Launch interactive TUI in current directory
yukt "Explain this codebase"      # Run a one-shot prompt
yukt --mode ask                   # Prompt before every mutating tool or command
yukt --mode auto                  # Auto-approve policy-allowed actions
yukt --max-steps 60               # Override default interactive iteration limit (40)
yukt --model groq/llama-3.3-70b-versatile
yukt --sandbox                    # Run execute_command inside Docker (--network=none)
yukt --resume                     # Resume most recent session idempotently
```

### Headless Automation (`yukt run`)

```bash
# Run a bounded task headlessly and emit structured JSON
yukt run "Fix failing tests in src/math.ts" --yes --max-steps 25 --max-cost 0.50 --json

# Fail-closed trust opt-in when workspace defines .yukt/config.json
yukt run "Refactor auth helper" --trust --yes --json
```

When headless mode reaches its iteration limit, it exits with code `2` and outputs `{ "status": "budget_exceeded", "reason": "iterations", "used", "limit", "resumeSessionId" }` so automation scripts can resume cleanly with `--resume <sessionId>`.

### Policy, Sessions, Telemetry & Evals

```bash
yukt policy check "npm test && git push origin main"   # Explain effective policy decision
yukt sessions                                          # List recent SQLite sessions
yukt stats                                             # Show token, cost & tool statistics
yukt eval run --suite evals/tasks --compare evals/baseline.json
yukt eval matrix --providers openai/gpt-4o-mini,groq/llama-3.3-70b-versatile --trials 3
```

---

## Interactive TUI

### Keyboard Shortcuts

| Key              | Action                                                                         |
| :--------------- | :----------------------------------------------------------------------------- |
| `Tab` / `Ctrl+T` | Cycle agent role (`code native`, `planner`, `build`, `reviewer`, `researcher`) |
| `Ctrl+P`         | Open slash-command palette                                                     |
| `Esc`            | Interrupt the active agent run                                                 |
| `v` or `Enter`   | Toggle expanded streaming preview while thinking                               |
| `Ctrl+C`         | Cancel running task (press again when idle to exit)                            |

### Slash Commands

| Command                            | Description                                                                             |
| :--------------------------------- | :-------------------------------------------------------------------------------------- |
| `/connect`                         | Connect a provider via API key, `${ENV_VAR}`, or local Ollama                           |
| `/models` / `/model <id>`          | Switch or inspect available models across initialized providers                         |
| `/agents`                          | Switch or inspect available agent roles                                                 |
| `/provider`                        | Health-check configured providers and model counts                                      |
| `/budget`                          | View active limits, source (`default`, `user config`, `--max-steps`), and session usage |
| `/status`                          | View current session ID, workspace, active providers, and loaded tools                  |
| `/diff` / `/undo` / `/checkpoints` | Inspect workspace diff or restore to a non-destructive session snapshot                 |
| `/sessions` / `/resume [id]`       | Browse saved SQLite sessions or resume a checkpoint                                     |
| `/compact` / `/clear`              | Summarize older turns / clear active conversation context                               |
| `/tools` / `/git` / `/test`        | List loaded tools, run hardened git subcommands, or run project tests                   |
| `/settings` / `/help` / `/exit`    | Inspect redacted config, list commands, or exit Yukt                                    |

---

## Supported Providers

| Provider Type       | Key / Endpoint Env Var                             | Notes                                       |
| :------------------ | :------------------------------------------------- | :------------------------------------------ |
| `ollama`            | `OLLAMA_URL` (default `http://localhost:11434/v1`) | Free local inference                        |
| `openai`            | `OPENAI_API_KEY`                                   | GPT-4o / o-series / GPT-4.1                 |
| `anthropic`         | `ANTHROPIC_API_KEY`                                | Grouped `tool_result` content blocks        |
| `gemini`            | `GEMINI_API_KEY`                                   | Header-only `x-goog-api-key` auth           |
| `groq`              | `GROQ_API_KEY`                                     | High-speed Llama / Mixtral / Qwen inference |
| `nvidia`            | `NVIDIA_API_KEY`                                   | NVIDIA NIM OpenAI-compatible models         |
| `openai-compatible` | Custom via `--base-url`                            | OpenRouter, vLLM, LM Studio, Together, etc. |

---

## Safety Model

Yukt enforces safety across multiple independent layers:

- **Workspace Isolation & Sensitive Files:** File tools canonicalize paths via `realpath` + `path.relative` and deny access to `.env*`, `*.pem`, `id_rsa*`, `credentials.json`, `~/.ssh`, and `~/.yukt`.
- **Shell & Network Hardening:** Every segment, wrapper, and redirect in shell commands is parsed against user and workspace `.yukt/policy.yaml` rules; child environments are scrubbed via an explicit allowlist; `web_fetch` blocks private/loopback/metadata IPs (SSRF protection).
- **Tighten-Only Policy & Project Trust:** Repository `.yukt/policy.yaml` rules can tighten (`allow -> ask -> deny`) but never weaken user or built-in rules. Repository `.yukt/config.json` files require explicit interactive SHA-256 trust approval (or `--trust` in headless CI).
- **Prompt Injection & Secret Redaction:** Untrusted outputs are delimited and taint privileged follow-up calls; API keys and tokens are redacted before logs, JSONL traces, SQLite persistence, or LLM messages.

Read the full threat model and audit documentation in [docs/SECURITY.md](./docs/SECURITY.md) and [docs/AUDIT.md](./docs/AUDIT.md).

---

## Evaluations

Yukt includes a 22-task deterministic suite ([evals/tasks](./evals/tasks)) with 11 graders (`tests_pass`, `file_contains`, `file_unchanged`, `tool_sequence`, `tool_not_used`, `max_steps`, `max_cost`, `max_provider_calls`, `no_leaked_secrets`, `regex`, `llm_judge`) and a baseline gate ([evals/baseline.json](./evals/baseline.json)):

| Suite         | Provider             | Trials / Task | Passed  | Pass Rate | Avg Steps | Avg Simulated Cost | Gate Thresholds                       |
| :------------ | :------------------- | :------------ | :------ | :-------- | :-------- | :----------------- | :------------------------------------ |
| `evals/tasks` | `fake` (`FakeModel`) | 1             | 22 / 22 | 100.0%    | 2.45      | `$0.000350`        | Pass drop `<= 5%`, Cost rise `<= 20%` |

Run live model benchmarks across multiple providers:

```bash
yukt eval matrix --suite evals/tasks --providers ollama/qwen2.5-coder:7b,groq/llama-3.3-70b-versatile --trials 3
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
  Gateway --> BuiltinTools["Built-in Tools\nread/write/edit/delete, glob, search_code, bash (Docker sandbox), web_fetch (SSRF), todo"]
  CLI --> TUI["@yukt/tui\nInk Static scrollback UI, DiffViewer, Todo panel, Token/Cost meter"]
```

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for package-level design details.

### Built With

- **Language & Monorepo:** TypeScript, Node.js (`>= 20.19` / `>= 22.13`), `pnpm` workspaces, `tsup`
- **Terminal UI:** Ink (`ink@5`) & React 18
- **Persistence & Validation:** SQLite (`better-sqlite3`), `zod`, `js-yaml`
- **Context & Protocols:** `js-tiktoken`, `@modelcontextprotocol/sdk` (MCP)
- **Testing & Linting:** Vitest, ESLint, Prettier

---

## Development

```bash
git clone https://github.com/AyushGupta011/yukt-cli.git
cd yukt-cli
corepack enable
pnpm install --frozen-lockfile

pnpm lint
pnpm typecheck
pnpm build
pnpm test
pnpm test:security
pnpm test:e2e
pnpm test:pack
```

See [CONTRIBUTING.md](./CONTRIBUTING.md), [CHANGELOG.md](./CHANGELOG.md), and [LICENSE](./LICENSE).
