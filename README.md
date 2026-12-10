# Yukt — Autonomous Coding Intelligence CLI

<p align="center">
  <b>An open-source, multi-model agentic coding assistant that runs in your terminal.</b><br/>
  Yukt uses a supervisor/sub-agent architecture to plan, code, test, debug, and review — all autonomously.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" />
  <img src="https://img.shields.io/badge/node-%3E%3D20.0.0-brightgreen" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-blue" />
</p>

---

## Features

- 🤖 **Multi-agent pipeline** — Planner → Coder → Tester → Debugger → Reviewer
- 🔌 **9 LLM providers** — Anthropic, OpenAI, Gemini, Groq, Ollama, NVIDIA, and more
- 🛠️ **Rich toolset** — read/write/edit files, search code, execute shell commands, git operations
- 🔒 **Safety layer** — prompt injection detection, workspace guard, secret scrubbing, budget limits
- 💬 **Interactive TUI** — streaming output, live agent pipeline, permission prompts
- 🚀 **One-shot mode** — `yukt "add unit tests to auth.ts"` and walk away
- 📦 **Monorepo** — clean package architecture for easy extension

---

## Installation

### From npm (when published)

```bash
npm install -g yukt
```

### From source

```bash
git clone https://github.com/your-org/yukt-cli
cd yukt-cli
pnpm install
pnpm build
npm link apps/cli
```

---

## Quick Start

### 1. Set your API key

```bash
# Anthropic Claude (recommended)
export ANTHROPIC_API_KEY=sk-ant-...

# Or OpenAI
export OPENAI_API_KEY=sk-...

# Or Google Gemini
export GEMINI_API_KEY=AIza...

# Or Groq (free tier available)
export GROQ_API_KEY=gsk_...

# Or use local Ollama (no key needed)
# ollama serve
```

### 2. Run interactively

```bash
yukt
```

### 3. Run a one-shot task

```bash
yukt "add error handling to all async functions in src/"
yukt "write unit tests for the UserService class" --model claude-3-5-sonnet-20241022
yukt "refactor the database layer to use connection pooling" --mode ask
```

---

## CLI Options

```
yukt [prompt] [directory]

Options:
  --model <model>     Model to use (e.g. claude-3-5-sonnet-20241022)
  --free              Use free/local models only (Ollama, Groq free tier)
  --resume <id>       Resume a previous session
  --mode <mode>       Execution mode: ask | edit | auto (default: edit)
  --debug             Enable verbose debug output
  -V, --version       Show version
  -h, --help          Show help
```

---

## Slash Commands (Interactive Mode)

| Command | Description |
|---------|-------------|
| `/help` | Show all commands |
| `/model <id>` | Switch the active model |
| `/models` | List all available models |
| `/connect <provider> <key>` | Save an API key |
| `/provider` | Check provider health |
| `/status` | Show session info |
| `/agents` | List agents and roles |
| `/tools` | List available tools |
| `/diff` | Show git diff of session changes |
| `/git <cmd>` | Run a git command |
| `/test` | Run the project's test suite |
| `/checkpoints` | Show recent git commits |
| `/undo` | Undo last commit (git reset --soft HEAD~1) |
| `/settings` | Show current configuration |
| `/clear` | Clear context |
| `/exit` | Exit yukt |

---

## Configuration

Yukt stores global config in `~/.yukt/config.json`:

```json
{
  "defaultModel": "claude-3-5-sonnet-20241022",
  "mode": "edit",
  "providers": [],
  "limits": {
    "maxToolCalls": 100,
    "maxAgentIterations": 3,
    "maxRuntimeSeconds": 1800
  }
}
```

Project-specific config can be placed in `.yukt/config.json` in your project root. It is merged with the global config.

---

## Architecture

```
apps/
  cli/                 — Entry point (Commander.js CLI)
packages/
  agents/              — Planner, Coder, Tester, Debugger, Reviewer, Researcher
  core/                — AgentRuntime, AgentContext, EventBus wiring
  models/              — LLM providers + model registry + router
  tools/               — File system, shell, git tools + ToolGateway
  safety/              — Prompt injection, workspace guard, budget limits
  context/             — Context builder, workspace scanner, memory
  storage/             — SQLite session persistence
  config/              — Config manager, credentials store
  shared/              — Shared types, EventBus
  tui/                 — Ink-based TUI components
```

---

## Supported Providers

| Provider | Models | Key Env Var |
|----------|--------|-------------|
| Anthropic | Claude 3.5 Sonnet/Haiku, Claude 3 Opus | `ANTHROPIC_API_KEY` |
| OpenAI | GPT-4o, GPT-4o-mini | `OPENAI_API_KEY` |
| Google Gemini | Gemini 1.5 Pro/Flash | `GEMINI_API_KEY` |
| Groq | Llama 3.1, Mixtral | `GROQ_API_KEY` |
| Ollama | Any local model | `OLLAMA_URL` (default: localhost:11434) |
| NVIDIA NIM | Llama, Mistral | `NVIDIA_API_KEY` |

---

## Development

```bash
# Install deps
pnpm install

# Build all packages in dependency order
pnpm build

# Watch mode (all packages)
pnpm dev

# Type check
pnpm typecheck

# Lint
pnpm lint

# Run tests
pnpm test

# Run a specific package
npm run build -w @yukt/core
```

---

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

---

## License

MIT — see [LICENSE](./LICENSE).
