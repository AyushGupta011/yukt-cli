# Yukt Security & Credentials Model

## Credential Storage Tradeoffs

Yukt supports multiple ways to authenticate against LLM providers:

1. **Recommended — Environment Variable References (`${ENV_VAR}`)**
   - Running `yukt provider add --type groq --api-key-env GROQ_API_KEY` (or storing `"${GROQ_API_KEY}"`) writes only the variable reference into `~/.yukt/credentials.json`, never the secret itself.
   - At runtime, Yukt expands `${VAR_NAME}` from the host environment in memory without echoing it to disk, logs, or traces.

2. **Fallback — Plaintext Credentials File (`~/.yukt/credentials.json`)**
   - When a literal API key is passed to `yukt provider add --api-key ...` or `/connect`, Yukt stores it in `~/.yukt/credentials.json`.
   - On POSIX systems (Linux/macOS), Yukt writes and `chmod`s `credentials.json` with mode `0600` (owner read/write only).
   - **Windows & Plaintext Caveat:** POSIX permission bits (`0o600`) do not enforce access control on Windows NTFS; security on Windows relies on user-profile directory ACLs. Any local process running under your OS user account can read `credentials.json`. For shared or CI environments, prefer `${ENV_VAR}` references or inject keys purely via process environment variables.

## Secret Handling Guarantees

- **Never logged or printed:** `yukt provider list`, `config`, `stats`, error output, and pino loggers never emit raw API keys.
- **Never placed in URLs:** All providers (including Google Gemini via the `x-goog-api-key` HTTP header) transmit credentials in request headers rather than query strings so keys do not leak in proxy/server access logs.
- **Redacted in traces & model outputs:** `OutputSafetyFilter` (`SecretDetector`) and `SessionTraceLogger` scrub common token/key formats (`sk-ant-`, `sk-`, `AIza`, `gsk_`, `nvapi-`, GitHub PATs, AWS access keys, JWTs, bearer tokens, and `KEY=VALUE` pairs) before content reaches the model, terminal, or `~/.yukt/logs/<sessionId>.jsonl`.
- **Child process env scrubbing:** `execute_command` spawns child processes with an explicit allowlist of non-secret environment variables (`PATH`, `HOME`/`USERPROFILE`, `TEMP`/`TMP`, etc.) so provider API keys are stripped from subshells and tools.
- **No workspace `.env` auto-loading:** Yukt does not auto-load `.env` files from untrusted project directories into its own process, and sensitive files (`.env*`, `*.pem`, `id_rsa*`, `credentials.json`) are blocked from read, write, list, and search tools.
