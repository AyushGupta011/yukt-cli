# Yukt CLI — Technical & Security Audit & Remediation Status

**Original Audit Date:** 2026-12-10  
**Remediation Branch:** `audit-fixes` (Phases 1A–6 completed 2026-12-11)  
**Scope:** Architecture, security, correctness, and testability audit of `yukt-monorepo` and verified closure status per finding.

---

## 0. Remediation Closure Summary

| Finding ID | Severity | Resolution Status | Commit(s) | Verification Notes |
| :--- | :--- | :--- | :--- | :--- |
| **CRIT-01** | Critical | **Closed** | `8e0611d`, `20698d9` | Unified `resolveWorkspacePath` / `isInsideDir` (`fs.realpath` + `path.relative`), closing sibling-prefix, symlink, and Windows path bypasses (`tests/security/security-hardening.test.ts`). |
| **CRIT-02** | Critical | **Closed** | `8e0611d`, `35a572c`, `20698d9` | Sensitive file guard enforced across read/write/list/search/shell args; removed `dotenv/config`; added child env allowlist scrubbing. |
| **CRIT-03** | Critical | **Closed** | `0c99707`, `20698d9`, `5421086` | Rebuilt `PolicyEngine` (`ask` default, segment/wrapper/redirect parser, `.yukt/policy.yaml` + `~/.yukt/policy.yaml`), removed `includes('dd')` bug, wired `--mode` in all modes. |
| **CRIT-04** | Critical | **Closed** | `5539f14`, `1622a86` | Wired `BudgetEnforcer` (`recordAgentIteration`, `recordToolCall`, `recordTokens`, `maxCostUsd`, `maxTimeMs`) into `AgentRuntime`. |
| **CRIT-05** | Critical | **Closed** | `bfa154b` | Fixed all 10 `tsc --noEmit` errors in `apps/cli`; `pnpm typecheck` passes across all workspace packages. |
| **HIGH-01** | High | **Closed** | `b3b9475`, `ff4782f` | Shared HTTP transport retries only transient errors (`429`, `5xx`, network/timeout) with backoff + jitter + `Retry-After` + `AbortSignal`; added `ModelRouter` fallback chain. |
| **HIGH-02** | High | **Closed** | `31a5f14` | Streamed tool-call deltas accumulated by `id`/index across partial chunks. |
| **HIGH-03** | High | **Closed** | `bef24e6` | Fixed Gemini (`x-goog-api-key` header, object `args`, `functionResponse` name) & Anthropic (`tool_result` grouping) with HTTP fixture contract tests. |
| **HIGH-04** | High | **Closed** | `b989d76`, `ff4782f`, `3340225` | Added `js-tiktoken` token meter, single-source messages, separated system prompt, pair-safe compaction + `/compact`, and abort pairing repair. |
| **HIGH-05** | High | **Closed** | `94a8d8b` | Upgraded `edit_file` (exact-match uniqueness check, `$`-safe replace, atomic write, unified diff) and `write_file` diff/summary. |
| **HIGH-06** | High | **Closed** | `94a8d8b` | Enforced `maxOutputBytes` truncation with marker and preserved both tool `output` and `error` on failed tool calls. |
| **HIGH-07** | High | **Closed** | `af161be`, `1622a86` | Wired `@yukt/storage` SQLite checkpoints, idempotent `yukt --resume`, `yukt sessions`, and non-destructive shadow git snapshots for `/undo` and `/diff`. |
| **HIGH-08** | High | **Closed** | `7f4a106` | Registered `openai-compatible` and `nvidia` in bootstrap and flattened `ModelInfo` capabilities in `listModels()`. |
| **HIGH-09** | High | **Closed** | `35a572c`, `5ca06fd` | Expanded `SecretDetector`, wired `OutputSafetyFilter` on tool/terminal/log outputs, added `${ENV_VAR}` references + `0600` credentials + `docs/SECURITY.md`. |
| **HIGH-10** | High | **Closed** | `3340225` | Single `AbortController` wired to `SIGINT`/Esc, fetch/tool cancellation, removed `stream()` -> `generate()` fallback on abort, exit `130`. |
| **MED-01** | Medium | **Closed** | `98d757f`, `3ca12aa`, `ed402b7` | Reconciled pnpm-only lockfile (`workspace:*`), added ESLint 9 `eslint.config.mjs`, `--passWithNoTests` for empty suites, and Ubuntu + Windows CI with eval gate. |
| **MED-02** | Medium | **Closed** | `1622a86` | Recorded real `latencyMs`, wired `SessionTraceLogger` JSONL telemetry + `yukt stats`, and fixed TUI `ToolStatus` stable IDs + status bar metrics. |
| **MED-03** | Medium | **Closed** | `306bb86` | Fixed `zodSchemaToJsonSchema` optional defaults, descriptions, enums, nested objects, and arrays across all tools. |
| **MED-04** | Medium | **Closed** | `306bb86`, `fd12b9f` | Replaced `shell: true` `grep` with pure-Node `search_code` honoring `.gitignore` negation patterns cross-platform. |
| **MED-05** | Medium | **Closed** | `fd12b9f` | Fixed double-escaped regexes in `@yukt/context` (`gitignore.ts`, `scanner.ts`, `relevance.ts`) with Windows path normalization tests. |
| **MED-06** | Medium | **Closed** | `a0ab70b`, `34cf52e` | Deleted all 6 unused sub-agent classes (`Planner`–`Researcher`) keeping minimal `Supervisor`; removed the 5 unimplemented slash entries (`/copy`, `/debug`, `/editor`, `/export`, `/fork`) from `CommandPalette.tsx`. |
| **LOW-01** | Low | **Closed** | `3aa4a4e` | Eliminated all `any` and `@ts-ignore` diagnostics (`pnpm lint` exits `0`). |
| **LOW-02** | Low | **Closed** | `b3b9475`, `3aa4a4e` | Consolidated shared HTTP retry transport and deduplicated OpenAI-compatible `generate`/`stream` boilerplate. |
| **LOW-03** | Low | **Closed** | `3aa4a4e` | Replaced `Math.random()` ID generation with `crypto.randomUUID()`; local `scratch/` excluded by `.gitignore`. |

---

## 1. Architecture Summary

### 1.1 Monorepo Layout

The project is a TypeScript/Node (`>=20.0.0`) monorepo using npm/pnpm workspaces (`apps/*`, `packages/*`), `tsup` for ESM + `.d.ts` bundling, `vitest` for testing, `zod` for schemas, `better-sqlite3` for storage, and `ink` (`react` 18) for the TUI:

```text
yukt-cli/
├── apps/cli/                  # `yukt` binary (Commander.js entry, bootstrap, one-shot, interactive TUI, slash commands)
├── packages/
│   ├── shared/                # Shared types, YuktError hierarchy, EventBus, pino logger, utils, constants
│   ├── config/                # Zod config schema, ConfigManager (~/.yukt/config.json + .yukt/config.json), FileCredentialStore
│   ├── storage/               # SQLite driver (better-sqlite3 WAL) & 7 repositories (currently unwired)
│   ├── models/                # LLMProvider interface, ProviderRegistry, ModelRegistry, ModelRouter, 8 providers
│   ├── tools/                 # ToolGateway, PolicyEngine, PermissionManager, fs/search/terminal/git tools
│   ├── context/               # ContextBuilder, ContextMemory, RepositoryScanner, RelevanceRanker, GitIgnoreFilter
│   ├── safety/                # SafetyLayer, BudgetEnforcer, CommandClassifier, WorkspaceGuard, PromptInjectionDetector, SecretDetector
│   ├── core/                  # AgentRuntime loop, zodSchemaToJsonSchema, AgentContext, SYSTEM_PROMPTS
│   ├── agents/                # SupervisorAgent + 6 sub-agents (Planner, Coder, Tester, Debugger, Reviewer, Researcher)
│   └── tui/                   # Ink React TUI components (App, InputPrompt, MessageList, PermissionPrompt, StatusBar, etc.)
├── scratch/                   # Ad-hoc Groq test scripts
├── tsconfig.json              # Strict TS base config (noUnusedLocals, noUncheckedIndexedAccess, etc.)
└── vitest*.config.ts          # Unit/integration, e2e, and security test configs
```

### 1.2 Entry Points & Execution Flow

1. **CLI Entry (`apps/cli/src/index.ts`)**: Loads `.env` via `import 'dotenv/config'`, parses `[prompt] [directory]` and flags (`--model`, `--free`, `--resume`, `--mode`, `--debug`) via Commander, and dispatches to `runOneShot()` (`apps/cli/src/commands/one-shot.ts`) or `startInteractive()` (`apps/cli/src/commands/interactive.ts`).
2. **Bootstrap (`apps/cli/src/bootstrap/index.ts`)**:
   - Initializes `ConfigManager` (`~/.yukt/config.json` merged with `<project>/.yukt/config.json`), `FileCredentialStore` (`~/.yukt/credentials.json`), and SQLite `Database` (`~/.yukt/sessions.db`).
   - Registers providers from env/credentials (`gemini`, `groq`, `anthropic`, `openai`), probes local Ollama (`http://localhost:11434/v1`), and loops `projectConfig.providers`.
   - Builds `ModelRegistry` + `ModelRouter`, `PolicyEngine` + `ToolGateway` (13 default tools), `SafetyLayer`, `EventBus`, `AgentRuntime`, and `createAgents()`.
3. **Agent Loop (`packages/core/src/agent-runtime.ts`)**:
   - `SupervisorAgent.execute()` (`packages/agents/src/supervisor.ts:16-23`) delegates directly to `AgentRuntime.runAgent(this, context)` — the 6 specialized sub-agents are never invoked.
   - `AgentRuntime.runAgent()` loops up to `limits.maxAgentIterations * 7` (`21` by default): checks `signal.aborted` and `safety.checkBudget()`, builds system prompt via `contextBuilder.build()`, calls `provider.stream()` (falling back to `provider.generate()` on any error), executes tool calls sequentially via `ToolGateway.execute()`, appends tool results to both `context.messages` and `contextBuilder`, and stops when the model returns a response with no `toolCalls`.

### 1.3 Provider Abstraction, Tools, Config, and Tests

- **Providers (`packages/models/src/`)**: `LLMProvider` defines `initialize`, `isAvailable`, `listModels`, `generate`, `stream`, `getCapabilities`. `BaseOpenAICompatibleProvider` powers `OpenAIProvider`, `GroqProvider`, `NvidiaProvider`, `OllamaProvider`, and `GenericOpenAIProvider`. `AnthropicProvider`, `GeminiProvider`, and `MockProvider` implement `LLMProvider` directly.
- **Tools (`packages/tools/src/`)**: 13 tools registered by `createDefaultTools()` (`read_file`, `write_file`, `edit_file`, `list_directory`, `search_files`, `search_code`, `execute_command`, `git_status`, `git_diff`, `git_log`, `git_branch`, `git_commit`, `git_push`), each with a Zod `inputSchema` and `ToolPolicy`.
- **Config & Keys (`packages/config/src/`)**: Global config in `~/.yukt/config.json`; credentials in `~/.yukt/credentials.json`; `.env` present in workspace root (gitignored in `.gitignore`, though workspace currently has no `.git` directory).
- **Tests**: Vitest runs `packages/*/src/**/*.test.ts`, `tests/unit/**/*.test.ts`, `tests/integration/**/*.test.ts`. Only 3 test files exist (23 tests total).

---

## 2. Build, Install, Lint, Typecheck & Test Results

| Check | Command Run | Result | Details |
| :--- | :--- | :--- | :--- |
| **Install (`pnpm`)** | `pnpm install --frozen-lockfile --offline` | **FAIL** | `ERR_PNPM_OUTDATED_LOCKFILE`: `apps/cli/package.json` added `dotenv@^17.4.2` and changed 10 `@yukt/*` deps from `workspace:*` to `*`. Running `pnpm <script>` also triggers `ERR_PNPM_FETCH_403` during `verifyDepsBeforeRun` (falls back to running scripts). Dual lockfiles exist (`pnpm-lock.yaml`, root `package-lock.json`, `packages/shared/package-lock.json`). |
| **Build** | `npm run build` | **PASS** | All 11 workspace packages compiled via `tsup` (ESM + `.d.ts`). Note: `tsup` uses esbuild and skips `tsc` typechecking in `apps/cli`. |
| **Typecheck** | `npm run typecheck` | **FAIL** | 10 packages pass; `apps/cli` (`yukt`) fails with **10 TypeScript errors** (`bootstrap/index.ts:1,188`, `interactive.ts:8,97,106,131`, `one-shot.ts:25`, `slash-commands.ts:2,42,108`), including `new OutputSafetyFilter()` missing required `SecretDetector` arg (`TS2554`) and `Message` missing `id` (`TS2345`). |
| **Lint** | `npm run lint` | **FAIL** | Exits code 1 (`eslint: 9.39.5`): `ESLint couldn't find an eslint.config.(js|mjs|cjs) file`. Root script also uses legacy `--ext .ts,.tsx` flag unsupported in ESLint 9 flat config. |
| **Unit Tests** | `npm test` | **PASS** | 3 files, 23/23 tests pass (`models.test.ts`: 7, `safety.test.ts`: 10, `tools.test.ts`: 6). `core`, `agents`, `config`, `context`, `storage`, `tui`, `cli`, and filesystem/command tools have **0 tests**. |
| **E2E Tests** | `npm run test:e2e` | **FAIL** | Exits code 1: `No test files found` (`tests/e2e/**/*.test.ts`). |
| **Security Tests** | `npm run test:security` | **FAIL** | Exits code 1: `No test files found` (`tests/security/**/*.test.ts`). |

---

## 3. Risk & Readiness Checklist (14-Point Audit)

| # | Area | Status | Evidence (`file:line`) & Analysis |
| :--- | :--- | :--- | :--- |
| 1 | **Bounded loop (steps, tokens, $, time) & graceful Ctrl+C** | **FAIL** | `packages/core/src/agent-runtime.ts:87,94-103` bounds iterations (`maxAgentIterations * 7 = 21`) and calls `safety.checkBudget()`. However, `BudgetEnforcer.recordToolCall()`, `recordAgentIteration()`, and `recordTokens()` (`packages/safety/src/budget-enforcer.ts:25-32`) are **never called**, so step/tool/token limits stay at `0` and never trigger; only `maxTimeMs` works. Cost ($) budgets are **MISSING** (`packages/config/src/schema.ts:3-10`). **Ctrl+C:** `one-shot.ts:45-47` aborts `controller`, but `runAgent()` catches errors and returns `{ status: 'failed' }` (`agent-runtime.ts:193-218`), so `one-shot.ts:67-70` exits `1` instead of `130` (`one-shot.ts:80-83` is unreachable), and `streamGenerate` (`agent-runtime.ts:291-294`) falls back to non-streaming `generate()` on abort! In `interactive.ts:179-181`, `SIGINT` calls `process.exit(0)` immediately; `abortController` (`interactive.ts:110`) is never hooked to `SIGINT` or `Esc` (`InputPrompt.tsx:210`). |
| 2 | **Tool errors handled vs crash loop** | **PASS** *(with bug)* | `ToolGateway.execute` (`packages/tools/src/gateway.ts:32-60`) and `AgentRuntime.executeToolCalls` (`packages/core/src/agent-runtime.ts:323-402`) catch errors and return `{ role: 'tool', ... }` observations to the model. **Bug:** `agent-runtime.ts:350` does `result.output || result.error || ''` — when `execute_command` fails with non-empty `stdout`/`stderr` (`execute-command.ts:56-57`), `result.error` (the exit code) is silently dropped. |
| 3 | **Schema validation & output truncation** | **FAIL** | **Validation (PASS with bug):** All tools use Zod schemas checked in `ToolGateway.execute` (`gateway.ts:40`). However, `zodSchemaToJsonSchema` (`agent-runtime.ts:11-67`) marks `.default()` fields as `required` (line 27 only checks `ZodOptional`) and drops `.describe()` on non-strings. **Truncation (FAIL):** `ToolPolicy.maxOutputBytes` (`1048576` in `read-file.ts:24`, `execute-command.ts:25`, etc.) is **never enforced** anywhere; unbounded output goes straight into `context.messages`. `web_fetch` and `todo` tools are **MISSING** (`packages/tools/src/index.ts:28-44`). |
| 4 | **Workspace restriction (traversal / symlink escape)** | **FAIL** | `resolveSafePath` (`packages/tools/src/filesystem/path-security.ts:8-14`) and `WorkspaceGuard.validatePath` (`packages/safety/src/workspace-guard.ts:6-12`) use `resolvedPath.startsWith(path.resolve(workspace))` without a trailing `path.sep` — a sibling directory `/workspace-evil/x` bypasses the check. Neither resolves symlinks (`fs.realpath`), allowing symlink escapes. `isSensitiveFile()` (`path-security.ts:16-25`) is **dead code** (`.env`, `.pem`, `id_rsa` can be read/written). `WorkspaceGuard.validateCommand` (`workspace-guard.ts:14-19`) is also **dead code**, and `execute_command` runs arbitrary shell commands with `shell: true`. |
| 5 | **Permission/approval system & dangerous command filtering** | **FAIL** | `PolicyEngine.evaluate()` (`packages/tools/src/policy-engine.ts:18-22`) ignores `this.rules` and `_input` completely. `PolicyEngine.evaluateCommand()` (`lines 24-43`) only checks naive prefixes/substrings: `ls; rm -rf ~` passes `'allow'` via `startsWith('ls')`, while `git add .` is **falsely blocked** because `'git add .'.includes('dd')` matches `'dd'` (`line 27,31`)! `CommandClassifier` (`packages/safety/src/command-classifier.ts`) and `SafetyLayer.validateCommand` (`safety-layer.ts:41-53`) are **dead code**. `bootstrap/index.ts:233-235` silently uses `AutoPermissionManager` in one-shot mode even for `--mode ask` or `--mode edit`; `AgentContext.mode` (`bootstrap/index.ts:257`) is never read. No `policy.yaml` support. |
| 6 | **API keys: logging, printing, commits, plaintext storage** | **FAIL** | `FileCredentialStore` (`packages/config/src/credentials.ts:31-34`) stores keys in plaintext JSON (`~/.yukt/credentials.json`; `0o600` is ineffective on Windows). `YuktConfigSchema` (`config/src/schema.ts:27`) permits plaintext `apiKey` in config files. `GeminiProvider` (`gemini.ts:86,148`) puts `?key=${this.apiKey}` in URLs. `SafetyLayer.validateOutput()` / `OutputSafetyFilter` (`safety-layer.ts:37-39`) is **never called** (and fails to compile at `bootstrap/index.ts:188`). `SecretDetector` (`secret-detector.ts:9-14`) misses Anthropic (`sk-ant-`), Gemini (`AIza`), Groq (`gsk_`), NVIDIA (`nvapi-`), GitHub (`ghp_`) keys. `execute_command` (`execute-command.ts:40`) inherits full `process.env` including keys loaded from `.env` (`apps/cli/src/index.ts:1`). |
| 7 | **Retry/backoff (transient only) & provider fallback** | **FAIL** | `fetchWithRetry` in `base-openai-compatible.ts:62-78`, `anthropic.ts:249-262`, and `gemini.ts:228-241` performs **zero retries** — it calls `fetch()` once and throws `ProviderError(..., retryable)` immediately. (`utils.ts:48-61` has an unused `retry()` helper without transient filtering). **Provider fallback** is **MISSING** (`ModelRouter.route()` in `model-router.ts:31-40` returns a single provider). |
| 8 | **Context handling: token counting, truncation, compaction, pairing** | **FAIL** | `ContextBuilder.estimateTokens` (`context-builder.ts:13-16`) uses `words * 1.3`. `AgentRuntime` (`agent-runtime.ts:105-115`) sends `...context.messages` **unbounded** and duplicates every tool result into both `context.messages` (`line 161`) and `contextBuilder` (`line 361`). `ContextBuilder.compact()` (`context-builder.ts:75-85`) is never called; `/compact` (`slash-commands.ts:183-187`) is a stub. **Pairing bugs:** (1) `executeToolCalls` (`agent-runtime.ts:309-310`) breaks mid-loop on abort, stranding tool calls without results; (2) `AnthropicProvider.mapMessages` (`anthropic.ts:52-60`) emits separate `user` messages per tool result instead of one grouped `user` message; (3) `GeminiProvider.mapMessages` (`gemini.ts:59,72`) sends `toolCallId` instead of function `name` and runs `JSON.parse()` on `tc.arguments` which is already an object (`gemini.ts:127`), crashing multi-turn tool use; (4) `streamGenerate` (`agent-runtime.ts:259-264`) matches deltas by `name` instead of `id`/index. |
| 9 | **Edit tool: exact-match + uniqueness check vs overwrite** | **FAIL** | `edit_file` (`packages/tools/src/filesystem/edit-file.ts:38-43`) checks `content.includes(oldText)` and calls `content.replace(oldText, newText)`. It does **not** check uniqueness (silently replaces only the first match when multiple matches exist), interprets `$`-patterns in `newText`, and returns `'File edited successfully.'` with no diff. `write_file` (`write-file.ts:32`) overwrites unconditionally without diff or snapshot. |
| 10 | **Sessions: persistence, resume, undo (git snapshot)** | **FAIL** | All 7 SQLite repositories (`SessionRepository`, `MessageRepository`, `AgentRunRepository`, `ToolCallRepository`, `CheckpointRepository`, `UsageRepository`, `PermissionRepository`) are **dead code** — never instantiated in `apps/cli`, `core`, or `agents`. `--resume` (`bootstrap/index.ts:209`) only assigns `sessionId`; no state/messages are loaded. `/sessions` (`slash-commands.ts:99-103`) is a stub. `/undo` (`slash-commands.ts:170-181`) runs raw `git reset --soft HEAD~1`, risking data loss on user commits. |
| 11 | **Streaming, cost tracking, observability/trace logs** | **FAIL** | **Streaming** exists (`agent-runtime.ts:224-304`) but breaks on OpenAI delta chunks lacking `function.name` (`base-openai-compatible.ts:259-267`) and `interactive.ts:61,68,73` creates mismatched timestamps so `updateTool()` never updates `ToolStatus`. **Cost tracking** is **MISSING** (only `costTier` exists; no token pricing or USD calculation). **Observability:** `EventBus` emits events, `latencyMs` is hardcoded to `0` (`agent-runtime.ts:148`), `createLogger` (`shared/src/logger.ts`) and `getLogsDir()` (`config/src/paths.ts:18`) are unused, and no JSONL trace or `stats` command exists. |
| 12 | **Tests: coverage, deterministic FakeModel, eval suite** | **FAIL** | Only 23 unit tests across 3 files; `e2e` and `security` suites are empty; `core`, `agents`, `tools/*`, `context`, `storage`, `config`, `cli` are untested. `MockProvider` (`providers/mock.ts`) lacks request recording, failure/retry simulation, and its `stream()` omits `id` on `tool_call_delta` (`line 76`), failing `agent-runtime.ts:261`. **Eval suite** is **MISSING**. |
| 13 | **Provider abstraction: custom OpenAI-compatible baseURL** | **FAIL** | `GenericOpenAIProvider` (`openai-compatible.ts`) and config schema `'openai-compatible'` (`schema.ts:25`) exist, **but** `bootstrap/index.ts:155-162` omits `'openai-compatible'` and `'nvidia'` from the `switch (pc.type)` statement (and never reads `OPENAI_COMPATIBLE_BASE_URL` / `NVIDIA_API_KEY`). Moreover, `GenericOpenAIProvider.listModels()` (`openai-compatible.ts:36`) and `NvidiaProvider.listModels()` (`nvidia.ts:34`) nest capabilities under `.capabilities` instead of spreading `...this.getCapabilities()`, causing `ModelRouter` (`model-router.ts:73`) to reject all their models. No `provider add` CLI command exists. |
| 14 | **Code quality: `any`, duplication, dead code, missing types** | **FAIL** | **110 lines** use `any` in non-test `packages/` and `apps/` source (`agent-runtime.ts`, all providers, all storage repos, `model-registry.ts`). `fetchWithRetry` is copy-pasted in 3 files; `generate()`/`stream()` fallback in `base-openai-compatible.ts:80-210` is duplicated. Extensive dead code (6 unused agent classes, 7 unused storage repos, unused safety/context classes, `CommandPalette` vs `slash-commands.ts` mismatch). |

---

## 4. Prioritized Findings Table

### Critical Severity

| ID | File : Line | Finding | Impact |
| :--- | :--- | :--- | :--- |
| **CRIT-01** | `packages/tools/src/filesystem/path-security.ts:4,10`<br>`packages/safety/src/workspace-guard.ts:8` | **Workspace path prefix bypass & no symlink resolution.** Uses `resolvedPath.startsWith(path.resolve(workspace))` without trailing separator or `fs.realpath`. | Sibling directories (e.g., `../yukt-cli-secrets`) and workspace symlinks pointing to `/etc/passwd` or `~/.ssh` bypass confinement. |
| **CRIT-02** | `packages/tools/src/filesystem/path-security.ts:16-25`<br>`packages/tools/src/filesystem/read-file.ts` | **`isSensitiveFile()` is dead code; `.env`/keys readable & writable.** `execute_command` (`execute-command.ts:40`) also inherits `process.env` containing `.env` API keys. | Model/prompt-injection can read `.env`, `~/.yukt/credentials.json` (if reachable), or dump API keys via `execute_command`. |
| **CRIT-03** | `packages/tools/src/policy-engine.ts:18-43`<br>`packages/tools/src/terminal/execute-command.ts:31-40`<br>`apps/cli/src/bootstrap/index.ts:233-235,257` | **Broken command filtering & ignored `--mode`.** `PolicyEngine.evaluate()` ignores `this.rules` and `_input`; `evaluateCommand` allows `ls; rm -rf ~` via `startsWith('ls')`, blocks `git add` via `includes('dd')`, and `one-shot.ts` forces `AutoPermissionManager` even in `--mode ask`/`edit`. `SafetyLayer.validateCommand` & `CommandClassifier` are never called. | Arbitrary destructive shell commands execute without approval in one-shot mode; legitimate commands like `git add` are blocked. |
| **CRIT-04** | `packages/core/src/agent-runtime.ts:87,100`<br>`packages/safety/src/budget-enforcer.ts:25-32` | **Step & token budgets never enforced.** `BudgetEnforcer.recordToolCall()`, `recordAgentIteration()`, and `recordTokens()` are never called; `AgentRuntime` only checks wall-clock time and a hardcoded `maxAgentIterations * 7` loop counter. | Runaway token spend and tool calls; configured `maxToolCalls` and `maxTokens` limits are completely ineffective. |
| **CRIT-05** | `apps/cli/src/bootstrap/index.ts:188`<br>`apps/cli/src/commands/interactive.ts:97,106,131` | **Broken build integrity (`tsc --noEmit` fails with 10 errors).** `new OutputSafetyFilter()` called with 0 args (requires `SecretDetector`), `Message` missing `id`, unused imports/vars. | `npm run typecheck` fails; `OutputSafetyFilter` throws at runtime if `.filter()` is invoked. |

### High Severity

| ID | File : Line | Finding | Impact |
| :--- | :--- | :--- | :--- |
| **HIGH-01** | `packages/models/src/providers/base-openai-compatible.ts:62-78`<br>`anthropic.ts:249-262`, `gemini.ts:228-241` | **`fetchWithRetry` performs zero retries; no provider fallback.** Immediately throws on 429/5xx/network errors; `ModelRouter` has no fallback chain. | Transient rate limits or network blips abort tasks immediately. |
| **HIGH-02** | `packages/core/src/agent-runtime.ts:258-265`<br>`base-openai-compatible.ts:259-267`<br>`packages/models/src/providers/mock.ts:76` | **Streaming tool-call argument assembly drops arguments.** Matches `tool_call_delta` by `name` (empty on subsequent OpenAI chunks and omitted in `MockProvider`) and checks `if (existing && event.toolCall.id)`. | Streamed tool calls execute with empty `{}` arguments, causing Zod validation loops or corrupt edits. |
| **HIGH-03** | `packages/models/src/providers/gemini.ts:54-76,86,127,148`<br>`packages/models/src/providers/anthropic.ts:52-60` | **Provider message-mapping bugs & URL key leak.** Gemini crashes with `JSON.parse` on already-parsed `tc.arguments` object, sends `toolCallId` as function name, and puts `?key=` in URLs. Anthropic emits separate `user` turns per tool result. | Multi-turn tool calling fails on Gemini and multi-tool turns fail on Anthropic; API key exposed in Gemini URLs. |
| **HIGH-04** | `packages/core/src/agent-runtime.ts:108-115,161,309-310,361` | **Unbounded context, duplicated tool results, broken abort pairing.** Tool outputs stored in both `context.messages` and `contextBuilder`; `compact()` never called; abort mid-tool-loop leaves orphan `toolCalls`. | Context overflow errors, wasted tokens, and invalid message history on follow-up turns. |
| **HIGH-05** | `packages/tools/src/filesystem/edit-file.ts:38-43`<br>`packages/tools/src/filesystem/write-file.ts:32` | **`edit_file` lacks uniqueness check & diff output.** `String.replace()` silently mutates only the first match when multiple exist and interprets `$`-patterns. | Silent wrong-location edits; no diff preview or pre-edit snapshot. |
| **HIGH-06** | `packages/tools/src/gateway.ts:32-60`<br>`packages/core/src/agent-runtime.ts:350` | **Tool output truncation never enforced & error message dropped.** `maxOutputBytes` is ignored; `result.output || result.error` discards exit code errors when stdout/stderr is non-empty. | Large files/command outputs blow up context; model misses non-zero exit status. |
| **HIGH-07** | `packages/storage/src/repositories/*.ts`<br>`apps/cli/src/bootstrap/index.ts:86-93,209`<br>`apps/cli/src/commands/slash-commands.ts:170-181` | **Session persistence, `--resume`, and `/undo` non-functional/unsafe.** Storage repos are dead code; `--resume` loads nothing; `/undo` runs `git reset --soft HEAD~1` directly on user commits. | Zero session continuity or auditability; `/undo` can revert user's manual commits. |
| **HIGH-08** | `apps/cli/src/bootstrap/index.ts:155-162`<br>`packages/models/src/providers/openai-compatible.ts:36`<br>`packages/models/src/providers/nvidia.ts:34` | **Custom OpenAI-compatible & NVIDIA providers broken.** Omitted in `bootstrap` switch; `listModels()` nests `capabilities` instead of spreading them so `ModelRouter` filters all their models out. | Users cannot use custom `baseURL` endpoints or NVIDIA NIM via config. |
| **HIGH-09** | `packages/safety/src/safety-layer.ts:37-39`<br>`packages/safety/src/secret-detector.ts:9-14`<br>`packages/config/src/credentials.ts:31-34` | **Secret redaction unused & incomplete; plaintext credential store.** `validateOutput()` is never wired; `SecretDetector` misses Anthropic/Gemini/Groq/NVIDIA/GitHub tokens; `credentials.json` is plaintext. | Secrets from tool output/env can be sent to LLMs or printed to terminal. |
| **HIGH-10** | `apps/cli/src/commands/one-shot.ts:45-47,67-83`<br>`apps/cli/src/commands/interactive.ts:110,179-181`<br>`packages/core/src/agent-runtime.ts:291-294` | **Broken Ctrl+C / cancellation.** `streamGenerate` falls back to `generate()` when aborted; `one-shot` exits `1` instead of `130`; `interactive` ignores `abortController` on `SIGINT`/`Esc`. | Ctrl+C does not cleanly stop streaming/tools or save state. |

### Medium Severity

| ID | File : Line | Finding | Impact |
| :--- | :--- | :--- | :--- |
| **MED-01** | `package.json:16`, `.github/workflows/ci.yml:37-49`, `pnpm-lock.yaml` | **CI/tooling broken out of the box.** ESLint 9 config missing; `pnpm-lock.yaml` out of sync with `apps/cli/package.json`; duplicate lockfiles; empty `e2e`/`security` test suites fail with exit 1. | Automated quality gates fail before any code runs. |
| **MED-02** | `packages/core/src/agent-runtime.ts:148`<br>`apps/cli/src/commands/interactive.ts:61,68,73` | **Observability & TUI status bugs.** `latencyMs` hardcoded to `0`; `interactive.ts` creates new `Date.now()` IDs on tool completion so `ToolStatus` never transitions from `running`; `logger.ts` unused; `gateway.ts:57` logs raw error objects via `console`. | Unusable tool status UI and missing latency/cost/trace telemetry. |
| **MED-03** | `packages/core/src/agent-runtime.ts:11-67` | **`zodSchemaToJsonSchema` drops `.default()` & descriptions.** Marks optional-with-default fields (`search_files.path`, `execute_command.timeout`) as `required` in tool schemas. | LLMs forced to guess defaults or fail validation. |
| **MED-04** | `packages/tools/src/filesystem/search-code.ts:45` | **`search_code` spawns `grep` with `shell: true` & unsanitized `query`.** Fails on Windows without `grep` in PATH and permits shell metacharacter injection via `query`/`filePattern`. | Cross-platform failure on Windows and command injection risk in search tool. |
| **MED-05** | `packages/context/src/gitignore.ts:17,39`<br>`packages/context/src/scanner.ts:78`<br>`packages/context/src/relevance.ts:32` | **Double-escaped regexes in `context` package.** `split('\\n')`, `/\\.test\\./`, `/\\s+/`, `.replace(/\\\\/g, '/')` match literal backslashes instead of newlines/dots/whitespace/paths. | `GitIgnoreFilter`, `isTestFile`, and `RelevanceRanker` silently malfunction. |
| **MED-06** | `packages/agents/src/*.ts`<br>`packages/tui/src/components/CommandPalette.tsx:11-24` | **Unused multi-agent classes & UI/command drift.** 6 sub-agents unused by `SupervisorAgent`; `CommandPalette` lists 5 unimplemented commands (`/copy`, `/debug`, `/editor`, `/export`, `/fork`). | Dead code confuses contributors and users. |

### Low Severity

| ID | File : Line | Finding | Impact |
| :--- | :--- | :--- | :--- |
| **LOW-01** | Across `packages/` & `apps/` (110 lines) | **Pervasive `any` usage** in `agent-runtime.ts`, all providers, all storage repos, and `model-registry.ts`. | Weakens strict TypeScript guarantees. |
| **LOW-02** | `packages/models/src/providers/*.ts` | **Duplicated `fetchWithRetry` & provider boilerplate** across 3 files, plus `generate()`/`stream()` duplication in `base-openai-compatible.ts`. | Higher maintenance burden and divergent fixes. |
| **LOW-03** | `packages/shared/src/utils.ts:3-10`<br>`scratch/` | `generateId` uses `Math.random()` instead of `crypto.randomUUID()`; `scratch/` test files live in repo root. | Non-cryptographic IDs and repo clutter. |

---

## 5. Keep / Refactor / Add Matrix

### KEEP (Solid Foundations)
- **Monorepo package boundaries** (`shared`, `config`, `storage`, `models`, `tools`, `context`, `safety`, `core`, `tui`, `cli`) — clean dependency DAG.
- **`EventBus` discriminated union (`YuktEvent`)** and **`YuktError` hierarchy** in `@yukt/shared`.
- **SQLite schema & repository pattern** in `@yukt/storage` (`WAL` + `foreign_keys = ON`, normalized tables for sessions, messages, runs, tool calls, checkpoints, usage, permissions).
- **`ToolGateway` + Zod input schema concept** in `@yukt/tools`.
- **Ink TUI components** (`MessageList`, `StreamingOutput`, `PermissionPrompt`, `StatusBar`, `DiffView`, `SelectDialog`) as the interactive UI shell.

### REFACTOR
- **Security & Policy (`@yukt/safety`, `@yukt/tools`)**: Unify `WorkspaceGuard` and `path-security.ts` with canonical `fs.realpath` + `path.sep` boundary checks + sensitive-file blocking; replace string-prefix `PolicyEngine` with `policy.yaml` + parsed command inspection + blocklist; wire `SafetyLayer` (including `OutputSafetyFilter` with expanded `SecretDetector` and `env` scrubbing for child processes) into `ToolGateway` and `AgentRuntime`.
- **Agent Runtime (`@yukt/core`)**: Enforce step, token, USD cost, and wall-time budgets by recording every turn/tool call in `BudgetEnforcer`; fix streaming tool-call delta accumulation by `id`/index; fix `zodSchemaToJsonSchema`; guarantee tool_call/tool_result pairing on abort; enforce `maxOutputBytes` truncation; return `error` + `output` together on failed tools.
- **Tools (`@yukt/tools`)**: Upgrade `edit_file` to exact-match + uniqueness validation + unified diff output + atomic write; replace `grep` `shell: true` in `search_code` with pure-Node/ripgrep `execFile` (no shell); align tool names/capabilities with Forge spec (`read`, `edit`, `write`, `glob`, `grep`, `bash`).
- **Providers & Models (`@yukt/models`)**: Implement real exponential backoff + jitter in shared HTTP transport for transient errors only (`429`, `5xx`, network timeouts); add provider fallback chains; fix `AnthropicProvider` tool_result grouping, `GeminiProvider` header auth (`x-goog-api-key`) & `functionResponse` / object `args`, and flatten `ModelInfo` capabilities in `NvidiaProvider` & `GenericOpenAIProvider`; expand `MockProvider` into a deterministic `FakeModel` with request capture and failure injection.
- **Context (`@yukt/context`)**: Fix regex escaping bugs in `gitignore.ts`, `scanner.ts`, `relevance.ts`; replace word-count heuristic with accurate token metering; separate system prompt from message history; implement pair-safe tool-output clearing and summarization compaction.
- **Build/Lint/CLI (`apps/cli`, root)**: Fix the 10 TypeScript errors in `apps/cli`; add ESLint 9 `eslint.config.mjs`; reconcile `pnpm-lock.yaml` / `package-lock.json`; remove `any` across `core`/`models`/`tools`/`storage`; wire `Database` repositories and graceful `SIGINT`/`Esc` cancellation.

### ADD (Missing from Forge Target Spec)
1. **Branding & CLI Commands**: Rebrand CLI/config (`forge`, `.forge/`, `forge run "<task>" --json`, `forge provider add`, `forge stats`).
2. **Missing Tools**: `web_fetch` (with SSRF protection & prompt-injection content wrapping), `todo` (structured task list state).
3. **Safety & Sandboxing**: `policy.yaml` rule engine (`allow | ask | deny`), untrusted-content prompt-injection wrapping (for files/web/MCP/command output), git-snapshot checkpoints & safe `/undo` (reverting only agent snapshots), optional Docker sandbox runner for `bash`.
4. **Cost Tracking & Observability**: Model pricing table + per-call/session USD calculation, JSONL trace writer (`~/.forge/logs/<session>.jsonl`), `forge stats` CLI.
5. **Context**: Token meter UI/telemetry and tree-sitter repo map (later phase).
6. **MCP Client**: Connect external MCP servers from config (`mcp.servers` schema already exists in `packages/config/src/schema.ts:38-48`) and expose their tools through `ToolGateway` with untrusted-output wrapping.
7. **Deterministic Eval Harness & CI Gate**: YAML task runner with temp repo fixtures, graders (`tests_pass`, `file_contains`, `tool_sequence`, `max_cost`, `max_steps`), multi-trial pass-rate calculation, `--compare baseline.json` regression gate, provider comparison matrix, and GitHub Actions CI running lint + typecheck + unit/security tests + eval gate.

---

## 6. Phased Migration Plan

> Execution rule: Fix critical/high findings first (each fix paired with unit/security tests), then refactor core abstractions, then add Forge Target Spec features in small, testable commits.

| Phase | Scope & Deliverables | Est. Effort |
| :--- | :--- | :--- |
| **Phase 1: Build, Lint & Critical Safety Fixes** | 1. Add ESLint 9 `eslint.config.mjs`, reconcile lockfile/workspace specifiers, fix all 10 `tsc` errors in `apps/cli`.<br>2. Fix `resolveSafePath` / `WorkspaceGuard` (`realpath` + `path.sep` + sensitive-file blocklist) + security tests.<br>3. Fix `PolicyEngine` (remove `includes('dd')` bug, enforce rules & dangerous-command blocklist), wire `SafetyLayer` into `ToolGateway` & `AgentRuntime`, enforce `--mode` in `one-shot`, scrub secrets from child-process `env`, wire `OutputSafetyFilter` + expand `SecretDetector`.<br>4. Enforce `BudgetEnforcer` counters (steps, tool calls, tokens, time, cost cap) and fix `Ctrl+C` (`SIGINT` / `Esc` abort, exit code `130`, abort-safe streaming). | **2–3 days** |
| **Phase 2: Core Loop, Tooling & Provider Correctness** | 1. Fix `AgentRuntime` streaming tool-call delta accumulation by `id`/index, tool error + output preservation, `maxOutputBytes` truncation, and `zodSchemaToJsonSchema` defaults/descriptions.<br>2. Upgrade `edit_file` (exact-match uniqueness check, diff output, `$`-safe replacement, atomic write); fix `search_code` (remove `shell: true` `grep`, pure-Node/rg fallback).<br>3. Fix `AnthropicProvider` (`tool_result` grouping), `GeminiProvider` (`x-goog-api-key` header, `args` object handling, `functionResponse` name), `NvidiaProvider`/`GenericOpenAIProvider` capability flattening, and `bootstrap` registration for `openai-compatible`/`nvidia`.<br>4. Build deterministic `FakeModel` and add unit tests for `AgentRuntime`, tools, and providers. | **2–3 days** |
| **Phase 3: Resilience, Context & Strict Typing Refactor** | 1. Implement real transient-only exponential backoff + jitter in shared HTTP transport and provider fallback chains in `ModelRouter`.<br>2. Fix `context` regex bugs (`gitignore.ts`, `scanner.ts`, `relevance.ts`), build token meter, remove duplicate tool-result injection, implement pair-safe tool-output clearing & summarization compaction.<br>3. Eliminate `any` across `@yukt/core`, `@yukt/models`, `@yukt/tools`, `@yukt/storage`; deduplicate provider code; prune/wire dead agent & TUI command definitions. | **2–3 days** |
| **Phase 4: Forge Identity, Persistence, Cost & Observability** | 1. Rebrand/alias `forge`, add `forge provider add` (any OpenAI-compatible `baseURL`, Ollama support) and `forge run "<task>" --json` headless mode.<br>2. Wire SQLite repositories for session persistence, `--resume`, `MessageRepository`, `UsageRepository`, and JSONL trace logs + `forge stats`.<br>3. Implement per-model pricing & USD cost tracking + budget enforcement.<br>4. Implement git-snapshot checkpoints and safe `/undo`. | **3–4 days** |
| **Phase 5: Forge Advanced Features (`policy.yaml`, Tools, MCP, Sandbox)** | 1. `policy.yaml` rule engine (`allow \| ask \| deny`) + TUI/CLI approval flow.<br>2. Add `web_fetch` (with SSRF guard) and `todo` tools; wrap untrusted content (web/files/MCP/command output) against prompt injection.<br>3. Add MCP client integration via `ToolGateway`.<br>4. Add optional Docker sandbox execution backend for `bash`. | **3–4 days** |
| **Phase 6: Eval Harness, Tree-Sitter Repo Map & CI Gate** | 1. Build YAML eval harness (repo fixtures, graders: `tests_pass`, `file_contains`, `tool_sequence`, `max_cost`, multi-trial pass-rate, `--compare baseline.json`, provider matrix).<br>2. Add tree-sitter repo map in `@yukt/context`.<br>3. Update GitHub Actions CI to gate on lint, typecheck, unit/security/e2e tests, and `FakeModel` eval baseline. | **3–4 days** |

---

**Next Step:** Review this audit and confirm approval to begin **Phase 1** (fixing CI/typecheck and critical/high safety issues with tests).
