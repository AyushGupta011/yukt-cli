# ESLint Backlog

Generated during **Phase 1A** after configuring ESLint 9 flat config (`eslint.config.mjs`) with `@eslint/js` recommended and `typescript-eslint` recommended rules (no rules disabled).

Total remaining errors: **129** (0 warnings).

## Summary by Rule

| Rule | Count | Target Phase |
| :--- | ---: | :--- |
| `@typescript-eslint/no-explicit-any` | 110 | Phase 1A (`mock.ts` replaced by `FakeModel`), Phase 2 (`tools`, `providers`), Phase 3 (`LOW-01`: eliminate `any` across `core`, `models`, `tools`, `storage`, `cli`, `tui`) |
| `@typescript-eslint/no-unused-vars` | 10 | Phase 1B (`agent-runtime.ts`, `secret-detector.ts`), Phase 3 (`config`, `context`, `models`, `tui`) |
| `no-useless-escape` | 5 | Phase 1B (`secret-detector.ts`, `constants.ts` while expanding `SecretDetector`) |
| `@typescript-eslint/ban-ts-comment` | 2 | Phase 3 (`packages/tui` `@ts-ignore` -> `@ts-expect-error` or typed props) |
| `@typescript-eslint/no-require-imports` | 1 | Phase 3 / Phase 4 (`apps/cli/src/commands/slash-commands.ts:145`) |
| `@typescript-eslint/no-unsafe-function-type` | 1 | Phase 3 (`packages/shared/src/event-bus.ts:4`) |

## Details by File

### `apps/cli`
- `apps/cli/src/commands/interactive.ts`: `:27`, `:133` (`@typescript-eslint/no-explicit-any`)
- `apps/cli/src/commands/one-shot.ts`: `:19`, `:59`, `:79` (`@typescript-eslint/no-explicit-any`)
- `apps/cli/src/commands/slash-commands.ts`: `:134`, `:150`, `:176`, `:221` (`@typescript-eslint/no-explicit-any`), `:145` (`@typescript-eslint/no-require-imports`)

### `packages/config`
- `packages/config/src/config-manager.ts`: `:23` `err`, `:98` `err` (`@typescript-eslint/no-unused-vars`)
- `packages/config/src/credentials.ts`: `:25` `err` (`@typescript-eslint/no-unused-vars`)

### `packages/context`
- `packages/context/src/gitignore.ts`: `:31` `error` (`@typescript-eslint/no-unused-vars`)
- `packages/context/src/scanner.ts`: `:70` `e` (`@typescript-eslint/no-unused-vars`)

### `packages/core`
- `packages/core/src/agent-runtime.ts`: `:11`, `:24`, `:40`, `:60`, `:193`, `:230`, `:234`, `:291`, `:306`, `:347`, `:354` (x2), `:388` (`@typescript-eslint/no-explicit-any`), `:127` `streamedContent`, `:291` `err` (`@typescript-eslint/no-unused-vars`)

### `packages/models`
- `packages/models/src/model-registry.ts`: `:30` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/anthropic.ts`: `:20`, `:45`, `:47`, `:62`, `:84`, `:108`, `:111`, `:142`, `:222`, `:258` (`@typescript-eslint/no-explicit-any`), `:239` `e` (`@typescript-eslint/no-unused-vars`)
- `packages/models/src/providers/base-openai-compatible.ts`: `:20`, `:21`, `:30`, `:32`, `:50` (x2), `:72`, `:102`, `:111`, `:113`, `:114`, `:133`, `:139`, `:181`, `:190`, `:192`, `:193`, `:264` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/gemini.ts`: `:20`, `:46`, `:47`, `:65`, `:88`, `:114`, `:150`, `:237` (`@typescript-eslint/no-explicit-any`), `:217` `e` (`@typescript-eslint/no-unused-vars`)
- `packages/models/src/providers/groq.ts`: `:40`, `:44`, `:46`, `:47` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/mock.ts`: `:10`, `:13`, `:20`, `:76` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/nvidia.ts`: `:25`, `:29`, `:30` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/ollama.ts`: `:24`, `:28`, `:30` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/openai-compatible.ts`: `:27`, `:31`, `:32` (`@typescript-eslint/no-explicit-any`)
- `packages/models/src/providers/openai.ts`: `:27`, `:31`, `:34`, `:35` (`@typescript-eslint/no-explicit-any`)

### `packages/safety` & `packages/shared`
- `packages/safety/src/secret-detector.ts`: `:12` (x2) (`no-useless-escape`)
- `packages/shared/src/constants.ts`: `:17` (x3) (`no-useless-escape`)
- `packages/shared/src/event-bus.ts`: `:4` (`@typescript-eslint/no-unsafe-function-type`)

### `packages/storage`
- `packages/storage/src/repositories/agent-run-repository.ts`: `:38`, `:54` (`@typescript-eslint/no-explicit-any`)
- `packages/storage/src/repositories/checkpoint-repository.ts`: `:30` (`@typescript-eslint/no-explicit-any`)
- `packages/storage/src/repositories/message-repository.ts`: `:26`, `:30` (`@typescript-eslint/no-explicit-any`)
- `packages/storage/src/repositories/permission-repository.ts`: `:31`, `:35`, `:40` (`@typescript-eslint/no-explicit-any`)
- `packages/storage/src/repositories/session-repository.ts`: `:34`, `:50`, `:64` (`@typescript-eslint/no-explicit-any`)
- `packages/storage/src/repositories/tool-call-repository.ts`: `:35` (`@typescript-eslint/no-explicit-any`)
- `packages/storage/src/repositories/usage-repository.ts`: `:35` (`@typescript-eslint/no-explicit-any`)

### `packages/tools`
- `packages/tools/src/filesystem/edit-file.ts`: `:47` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/filesystem/list-directory.ts`: `:51` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/filesystem/read-file.ts`: `:42` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/filesystem/search-code.ts`: `:62` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/filesystem/search-files.ts`: `:40` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/filesystem/write-file.ts`: `:39` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/gateway.ts`: `:56` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/git/git-tools.ts`: `:40`, `:64`, `:88`, `:112`, `:141`, `:165` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/terminal/execute-command.ts`: `:68` (`@typescript-eslint/no-explicit-any`)
- `packages/tools/src/tools.test.ts`: `:14` (`@typescript-eslint/no-explicit-any`)

### `packages/tui`
- `packages/tui/src/components/InputDialog.tsx`: `:32` (`@typescript-eslint/ban-ts-comment`)
- `packages/tui/src/components/SelectDialog.tsx`: `:48` (`@typescript-eslint/ban-ts-comment`)
- `packages/tui/src/renderer.ts`: `:10` (x2) (`@typescript-eslint/no-explicit-any`), `:21` `e` (`@typescript-eslint/no-unused-vars`)
