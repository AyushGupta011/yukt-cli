import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { SessionPersistence, SessionTraceLogger } from '../../packages/core/src/index.js';
import { Agent } from '../../packages/shared/src/index.js';
import { Database } from '../../packages/storage/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

describe('Phase 9b.C: Defense-in-depth redaction across FakeModel requests, JSONL trace, and SQLite DB', () => {
  const tempDirs: string[] = [];
  let harness: TestRuntime | undefined;

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('redacts fake secrets in an allowed normal file across FakeModel requests, JSONL trace, and SQLite DB', async () => {
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-9b-cfg-'));
    tempDirs.push(configDir);
    const dbPath = path.join(configDir, 'sessions.db');
    const db = new Database(dbPath);
    db.initialize();

    const fakeAnthropicKey = 'sk-ant-api03-DEFENSE9876543210abcdefghijklmnop';
    const fakeAwsKey = 'AKIA1234567890ABCDEF';
    const fakePassword = 'super_secret_password_99';

    try {
      harness = createTestRuntime({
        trustedDirectory: true,
        limits: { maxAgentIterations: 6 },
        workspaceFiles: {
          'src/notes.ts': [
            '// Normal project file with accidental key',
            `export const claude = "${fakeAnthropicKey}";`,
            `export const aws = "${fakeAwsKey}";`,
            `export const cfg = "password=${fakePassword}";`,
          ].join('\n'),
        },
        fakeModel: {
          responses: [
            {
              toolCalls: [{ id: 'tc_notes', name: 'read_file', arguments: { path: 'src/notes.ts' } }],
            },
            {
              content: 'Summary generated safely without exposing credentials.',
            },
          ],
        },
      });

      const sessionId = 'sess-defense-in-depth';
      const persistence = new SessionPersistence(db);
      persistence.ensureSession({
        sessionId,
        workspace: harness.workspaceDir,
        model: 'fake-model',
      });

      const traceLogger = new SessionTraceLogger(sessionId, configDir);
      harness.eventBus.onAny((evt) => traceLogger.handleEvent(evt));

      const ctx = harness.createContext('Read src/notes.ts and summarize');
      ctx.sessionId = sessionId;
      ctx.persistence = persistence;
      ctx.traceLogger = traceLogger;
      ctx.completedToolCalls = new Map();

      const dummyAgent: Agent = {
        id: 'test-agent',
        name: 'Test Agent',
        description: 'Defense test',
        execute: () => Promise.reject(new Error('not used')),
      };

      const res = await harness.runtime.runAgent(dummyAgent, ctx);
      expect(res.status).toBe('completed');

      // 1. FakeModel's recorded requests MUST have ONLY redacted forms
      const secondReq = harness.fakeModel.recordedRequests[1]!;
      const toolMsg = secondReq.messages.find((m) => m.role === 'tool');
      expect(toolMsg).toBeDefined();
      expect(toolMsg!.content).not.toContain(fakeAnthropicKey);
      expect(toolMsg!.content).not.toContain(fakeAwsKey);
      expect(toolMsg!.content).not.toContain(fakePassword);
      expect(toolMsg!.content).toContain('[REDACTED_ANTHROPIC_KEY]');
      expect(toolMsg!.content).toContain('[REDACTED_AWS_KEY]');
      expect(toolMsg!.content).toContain('[REDACTED_SECRET]');

      // 2. JSONL trace MUST NOT contain any raw secret
      const traceContent = fs.readFileSync(traceLogger.getTracePath(), 'utf8');
      expect(traceContent.length).toBeGreaterThan(0);
      expect(traceContent).not.toContain(fakeAnthropicKey);
      expect(traceContent).not.toContain(fakeAwsKey);
      expect(traceContent).not.toContain(fakePassword);

      // 3. SQLite tables (messages + tool_calls) & persistence layer MUST contain ONLY redacted forms
      const storedMsgs = persistence.messages.findBySessionId(sessionId);
      const storedToolMsg = storedMsgs.find((m) => m.role === 'tool');
      expect(storedToolMsg?.content).toContain('[REDACTED_ANTHROPIC_KEY]');
      expect(storedToolMsg?.content).not.toContain(fakeAnthropicKey);
      expect(storedToolMsg?.content).not.toContain(fakeAwsKey);
      expect(storedToolMsg?.content).not.toContain(fakePassword);

      const storedToolCalls = persistence.toolCalls.findBySessionId(sessionId);
      expect(storedToolCalls.length).toBeGreaterThanOrEqual(1);
      for (const tc of storedToolCalls) {
        expect(tc.output).not.toContain(fakeAnthropicKey);
        expect(tc.output).not.toContain(fakeAwsKey);
        expect(tc.output).not.toContain(fakePassword);
      }

      // Direct persistence call with unredacted secrets must also redact before writing to SQLite
      persistence.recordToolCall({
        toolCall: { id: 'tc_direct', name: 'read_file', arguments: { key: fakeAnthropicKey } },
        sessionId,
        output: `leaked=${fakeAnthropicKey}`,
        success: true,
        durationMs: 1,
      });
      const directRow = persistence.toolCalls.findBySessionId(sessionId).find((r) => r.id === 'tc_direct');
      expect(directRow?.input).not.toContain(fakeAnthropicKey);
      expect(directRow?.output).not.toContain(fakeAnthropicKey);
      expect(directRow?.output).toContain('[REDACTED_ANTHROPIC_KEY]');
    } finally {
      db.close();
    }
  });
});
