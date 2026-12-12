# Yukt Security & Threat Model

## Threat Model Overview

Yukt operates locally on a developer's workstation and executes LLM-chosen tool calls (file reads/writes, shell commands, web fetches, MCP servers). Yukt enforces **defense-in-depth** across credential handling, path isolation, command execution, network egress, and prompt injection.

### Protected Against (In Scope)

1. **Workspace Path Escape & Symlink Attacks**
   - All file tools (`read_file`, `write_file`, `edit_file`, `delete_file`, `list_directory`, `search_code`, `glob_files`) and allowlisted shell command path arguments resolve through a single canonical guard (`resolveWorkspacePath` + `isSensitivePath` in `@yukt/safety`).
   - Uses `fs.realpathSync` on the deepest existing ancestor combined with `path.relative`, closing sibling-prefix bypasses (`../proj-evil`), symlink/junction escapes, Windows `\\?\` prefixes, mixed case, 8.3 short names, alternate data streams (`:stream`), trailing spaces/dots, reserved device names (`CON`, `NUL`), and UNC/drive changes.
2. **Sensitive File Exfiltration**
   - Pattern & directory guards deny read, write, edit, search, list, and allowlisted shell reads on `.env*`, `*.pem`, `*.key`, `id_rsa*`, `credentials.json`, `~/.ssh`, `~/.yukt`, `~/.aws`, `~/.gnupg`, etc.
   - Workspace `.env` files are never auto-loaded into the CLI process.
3. **Unintended or Destructive Shell Execution**
   - Default tool policy is **`ask`**; only a narrow read-only command allowlist auto-approves without prompting.
   - Commands are parsed into segments across `;`, `&&`, `||`, `|`, `&`, `$()`, backticks, newlines, wrappers (`cmd /c`, `powershell -c`, `bash -c`, `env`), and output redirections (`>` / `>>`), requiring **every segment** to be independently allowed.
   - `.yukt/policy.yaml` (project) and `~/.yukt/policy.yaml` (user) provide schema-validated `allow | ask | deny` rules (`unknown` tools default-deny, `git push` denied by default across tool and shell, `git commit` requires approval). Project-level `.yukt/policy.yaml` rules can **only tighten** permissions (`allow -> ask/deny`, `ask -> deny`) and can never loosen user or built-in policy.
   - Glob patterns in search and directory listing tools are bounded (`512` max length, max brace depth `3`, max brace groups `8`) to prevent brace-expansion CPU/memory DoS.
7. **Untrusted Repository Config Isolation (`trusted-projects.json`)**
   - Repository `.yukt/config.json` cannot start MCP servers, register/override provider `baseUrl` endpoints, or access/resolve credentials unless the user explicitly trusts the canonical directory path.
   - Trust is stored keyed by SHA-256 hash of `.yukt/config.json` in `~/.yukt/trusted-projects.json`; any modification to `.yukt/config.json` invalidates trust and re-prompts interactively. Headless `yukt run` refuses untrusted project config unless `--trust` is passed.
   - Child processes receive a strict **environment variable allowlist** (`PATH`, `HOME`/`USERPROFILE`, `TEMP`/`TMP`, `SystemRoot`, etc.) — provider API keys are stripped from child environments.
4. **Secret Leakage in Outputs & Traces**
   - `OutputSafetyFilter` (`SecretDetector`) and `SessionTraceLogger` redact keys (`sk-ant-`, `sk-`, `AIza`, `gsk_`, `nvapi-`, GitHub PATs, AWS keys, JWTs, bearer tokens, and `KEY=VALUE` assignments) before outputs reach the model, terminal, or `~/.yukt/logs/<sessionId>.jsonl`.
   - API keys are never embedded in request URLs (e.g. Gemini uses the `x-goog-api-key` HTTP header).
5. **Prompt Injection & Untrusted Content Taint**
   - Untrusted content from `read_file`, `execute_command`, `web_fetch`, `search_code`, and MCP tool outputs is wrapped in clearly delimited untrusted-data blocks alongside an explicit system instruction not to follow embedded directives.
   - `PromptInjectionDetector` inspects tool outputs; flagged turns set a session **taint lock** that disables auto-approval for subsequent privileged/mutating tools (`execute_command`, `write_file`, `edit_file`, `delete_file`, MCP writes) until human approval or turn completion.
6. **SSRF in `web_fetch`**
   - Validates URL schemes (`http:`/`https:`), resolves DNS records prior to connecting, blocks localhost/loopback, RFC1918 private networks, IPv6 ULA/link-local, and cloud metadata endpoints (`169.254.169.254`), re-validates every HTTP redirect hop, and enforces strict timeout and response size limits.

### Explicit Non-Goals & Limitations (Out of Scope / Assumptions)

1. **OS Kernel Isolation Without `--sandbox`:** When `execute_command` is approved to run without `--sandbox`, arbitrary permitted binaries execute under the caller's OS user privileges. Use `yukt --sandbox` (Docker `--network=none`, `--cap-drop=ALL`, memory/CPU caps, non-root user) when executing untrusted build scripts or third-party tests.
2. **Host Compromise / Local User Account ACLs:** Security boundaries cannot stop another process already running under the same OS user account from reading `~/.yukt` files or memory.
3. **Model Reasoning Integrity:** Prompt injection detection reduces escalation risk via structural delimiters and taint locks, but cannot mathematically guarantee an LLM ignores subtle adversarial phrasing in legitimate source comments.
4. **Enterprise Data Residency / DLP:** Once a user consents to send workspace files or snippets to a remote LLM provider, provider-side retention and training policies apply; use local **Ollama** (`yukt --free`) for air-gapped or strictly local inference.

---

## Layers and Limits

> **Operational Warning:** Do **not** run Yukt in directories containing production secrets, live cloud/database credentials, or untrusted third-party repositories unless you have audited the repository configuration (`.git/config`, `.gitattributes`, `.yukt/`, build/hook scripts) first. Yukt's controls provide defense-in-depth layers, **not complete isolation or guaranteed protection**.

1. **Sensitive-File Denylist (Best Effort, Not Complete)**
   - `SENSITIVE_FILE_POLICY` (`packages/tools/src/filesystem/path-security.ts`) blocks `.git/**`, `.env*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `*.jks`, `*.keystore`, `*.tfstate*`, `*.tfvars*`, `*.kdbx`, `*.secret`, `.vault*`, `secrets.*`, `.npmrc`, `.netrc`, `.git-credentials`, `.pypirc`, `.docker/config.json`, `.kube/**`, `gh/hosts.yml`, `credentials.json`, `service-account*.json`, `id_rsa*`/`id_ed25519*`/`id_ecdsa*`/`id_dsa*`, `.aws/**`, `.ssh/**`, `.yukt/**`, and `.gnupg/**` across file tools, glob expansion, and allowlisted shell-command arguments.
   - **Known gap — Denylist incompleteness:** Filename and path patterns cannot cover every possible secret file (such as custom-named token files, local DB dumps, or application-specific configs), nor do they restrict binaries inside an approved arbitrary shell command without `--sandbox`. Keep production credentials out of agent workspaces.

2. **Content Redaction (`SecretDetector` / `OutputSafetyFilter`)**
   - `SecretDetector` scans and redacts recognized secret formats across tool outputs, git stdout/stderr, outgoing model request messages, JSONL traces, and SQLite persistence (`SessionPersistence`).
   - **Known gap:** Redaction matches known provider prefixes and structured `KEY=VALUE` assignments; high-entropy strings or proprietary tokens without recognizable headers may not be matched.

3. **Project Trust Prompt & Approval Policy (`ProjectTrustStore` + `PolicyEngine`)**
   - Unrecognized or modified `.yukt/config.json` files are ignored (MCP servers, project `baseUrl`, and credential overrides disabled) until approved interactively or via `--trust` (headless runs fail closed without `--trust`).
   - Mutating tools, code-execution-capable writes (`package.json`, `.husky/**`, `.github/workflows/**`, `.vscode/**`, `Makefile`, `*.sh`, `*.ps1`, `*.bat`), MCP tools, git commands in untrusted directories, and any non-allowlisted or syntactically ambiguous shell commands default to **`ask`** (never auto-allowed). Both `ToolGateway` and `yukt policy check` share `PolicyEngine.evaluateToolPolicy`.

4. **Hardened Git Execution & Known Git Gaps**
   - Direct `.git/**` reads via file tools or `cat`/`type`/`Get-Content` are denied; git invocations force `-c core.fsmonitor=false -c core.hooksPath=<empty> -c diff.external= -c core.pager=cat`, `--no-ext-diff --no-textconv`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_TERMINAL_PROMPT=0`, and sensitive `:(exclude)` pathspecs on `diff`/`log`/`show`.
   - **Known gap — Git history leaks:** Secrets previously committed under custom filenames (outside the sensitive pattern list) or surfaced via approved arbitrary commands can exist inside git objects/history; pathspec exclusions and `SecretDetector` reduce exposure on common patterns but cannot sanitize unrecognized secrets already stored in git history.
   - **Known gap — Git filter / diff / merge drivers:** Git does not support a generic `-c filter.*=` wildcard disable flag. Yukt mitigates repo-local `.git/config` drivers (`filter.<name>.clean`/`smudge`/`process`, `diff.<name>.command`/`textconv`, `merge.<name>.driver`, plus `core.fsmonitor`, `diff.external`, `core.hooksPath`, `include.path`) by inspecting `.git/config` without spawning git (`detectUnsafeGitRepoConfig`), disabling auto-approval (`ask`) whenever any are present, and injecting explicit `-c <driver>=` empty overrides for local section names. However, drivers pulled via `[include]` / `[includeIf]` or user-global git configuration outside `.git/config` remain a risk in approved multi-command shells or untrusted repositories.

---

## Credential Storage Tradeoffs

Yukt supports two ways to authenticate against LLM providers:

1. **Recommended — Environment Variable References (`${ENV_VAR}`)**
   - Running `yukt provider add --type groq --api-key-env GROQ_API_KEY` (or storing `"${GROQ_API_KEY}"`) writes only the variable reference into `~/.yukt/credentials.json`, never the secret itself.
   - At runtime, Yukt expands `${VAR_NAME}` from the host environment in memory without echoing it to disk, logs, or traces.

2. **Fallback — Plaintext Credentials File (`~/.yukt/credentials.json`)**
   - When a literal API key is passed to `yukt provider add --api-key ...` or `/connect`, Yukt stores it in `~/.yukt/credentials.json`.
   - On POSIX systems (Linux/macOS), Yukt writes and `chmod`s `credentials.json` with mode `0600` (owner read/write only).
   - **Windows & Plaintext Caveat:** POSIX permission bits (`0o600`) do not enforce access control on Windows NTFS; security on Windows relies on user-profile directory ACLs. Any local process running under your OS user account can read `credentials.json`. For shared or CI environments, prefer `${ENV_VAR}` references or inject keys purely via process environment variables.

---

## Dependency Audit Status (`pnpm audit --prod` and `pnpm audit`)

- Running `pnpm audit --prod` reports **0 known vulnerabilities in production dependencies**.
- Running full `pnpm audit` (including development dependencies) also reports **0 known vulnerabilities found** (down from 32 dev advisories after upgrading `vitest@^4.1.12` / `vite@8.4.2`, `eslint@^10.17.0` + `typescript-eslint@^8.75.0`, removing `rimraf` in favor of `scripts/clean.mjs`, and setting `pnpm-workspace.yaml` overrides for `source-map-js >=1.2.2`, `esbuild >=0.28.1`, and `vite >=6.4.4`).

All 13 production advisories identified prior to release hardening were closed by upgrading direct floors, pruning unused dependencies, upgrading `glob` to `^15.0.3`, adding `pnpm-workspace.yaml` overrides (`cross-spawn >=7.1.1`, `ws >=8.23.2`), and migrating from Zod 3 + `zod-to-json-schema` to Zod `^4.6.6` (`4.6.7`) with native `z.toJSONSchema`:

| Package | Advisory ID(s) | Previous Severity | Resolution |
| :--- | :--- | :--- | :--- |
| `cross-spawn` | `GHSA-ghv9-86vm-4v8m`, `GHSA-m6qr-m48x-3xhh`, `GHSA-w3gc-668g-rf8f` | Critical / High / High | Direct floor `^7.1.1` (`7.1.2`) + `glob@^15.0.3` drops `foreground-child` |
| `zod` | `GHSA-mrhx-c7xc-m3w5` | High | Upgraded to `^4.6.6` (`4.6.7`) + native `z.toJSONSchema` (removed `zod-to-json-schema`) |
| `ws` | `GHSA-37g9-w4hg-h9qr` | High | Direct floor `^8.23.2` + `ink@^5.2.1` + override `>=8.23.2` |
| `brace-expansion` | `GHSA-qhr7-859c-m2p7`, `GHSA-6j4f-fj2g-mc7p`, `GHSA-q2hr-2g5m-vwhr` | High / High / Moderate | Upgraded `glob@^15.0.3` (`minimatch@^11.0.12` -> `brace-expansion@5.1.4`) |
| `glob` | `GHSA-3g3m-2fjr-6pw4`, `GHSA-c6wh-w8c3-cv3g` | Moderate / Moderate | Upgraded `glob@^15.0.3` + added pattern length (`512`) and brace depth (`3`) caps |
| `minimatch` | `GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4` | Moderate / Moderate | Upgraded `glob@^15.0.3` (`minimatch@^11.0.12`) |
| `fast-copy` (`pino-pretty`) | `GHSA-jggr-w7fw-pc2j` | Moderate | Removed unused `pino-pretty` from `@yukt/shared` |

GitHub Actions CI enforces `pnpm audit --prod --audit-level=high` as a blocking step (without `continue-on-error`), alongside a weekly non-blocking full `pnpm audit` issue-reporting workflow (`.github/workflows/security-audit.yml`) and Dependabot (`.github/dependabot.yml`).

