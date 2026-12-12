import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { bootstrap } from '../../apps/cli/src/bootstrap/index.js';
import {
  SessionPersistence,
  SessionTraceLogger,
  WorkspaceSnapshotManager,
} from '../../packages/core/src/index.js';
import { FakeModel, ModelRegistry, ModelRouter, ProviderRegistry } from '../../packages/models/src/index.js';
import { Agent, YuktEvent } from '../../packages/shared/src/index.js';
import { Database } from '../../packages/storage/src/index.js';
import { createTestRuntime, TestRuntime } from '../helpers/test-runtime.js';

function createDummyAgent(): Agent {
  return {
    id: 'test-supervisor',
    name: 'Test Supervisor',
    description: 'test agent',
    execute: async () => ({
      agentId: 'test-supervisor',
      status: 'completed',
      output: '',
      filesChanged: [],
      toolCalls: 0,
      tokensUsed: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      durationMs: 0,
    }),
  };
}

describe('Phase 4: Persistence, safe undo, cost tracking, JSONL traces, and TUI tool IDs', () => {
  const tempDirs: string[] = [];
  let harness: TestRuntime | undefined;

  const makeTempDir = (prefix: string): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  };

  afterEach(() => {
    harness?.cleanup();
    harness = undefined;
    for (const d of tempDirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('persists sessions, messages, tool calls, usage with real latencyMs, and agent runs across steps (HIGH-07)', async () => {
    const configDir = makeTempDir('yukt-cfg-');
    const db = new Database(path.join(configDir, 'sessions.db'));
    db.initialize();

    try {
      const persistence = new SessionPersistence(db);
      harness = createTestRuntime({
        workspaceFiles: { 'hello.txt': 'world' },
        fakeModel: {
          id: 'openai',
          modelId: 'gpt-4o-mini',
          costTier: 'low',
          responses: [
            {
              chunkSize: 100,
              delayMs: 15,
              toolCalls: [{ id: 'tc_read_1', name: 'read_file', arguments: { path: 'hello.txt' } }],
              usage: { inputTokens: 1000, outputTokens: 200, totalTokens: 1200 },
            },
            {
              chunkSize: 100,
              content: 'Read complete.',
              usage: { inputTokens: 1500, outputTokens: 100, totalTokens: 1600 },
            },
          ],
        },
      });

      const ctx = harness.createContext('Read hello.txt');
      ctx.sessionId = 'sess-persist-1';
      ctx.persistence = persistence;
      ctx.completedToolCalls = new Map();

      const result = await harness.runtime.runAgent(createDummyAgent(), ctx);

      expect(result.status).toBe('completed');
      expect(result.steps).toBe(2);
      expect(result.costKnown).toBe(true);
      expect(result.costUsd).toBeGreaterThan(0);

      const session = persistence.sessions.findById('sess-persist-1');
      expect(session?.status).toBe('completed');

      const messages = persistence.messages.findBySessionId('sess-persist-1');
      expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);

      const toolCalls = persistence.toolCalls.findBySessionId('sess-persist-1');
      expect(toolCalls).toHaveLength(1);
      expect(toolCalls[0]?.id).toBe('tc_read_1');
      expect(toolCalls[0]?.success).toBe(true);

      const agg = persistence.usage.getAggregatedUsage('sess-persist-1');
      expect(agg.inputTokens).toBe(2500);
      expect(agg.outputTokens).toBe(300);
      expect(agg.totalLatency).toBeGreaterThanOrEqual(5);

      const runs = persistence.agentRuns.findBySessionId('sess-persist-1');
      expect(runs).toHaveLength(1);
      expect(runs[0]?.steps).toBe(2);
      expect(runs[0]?.status).toBe('completed');
    } finally {
      db.close();
    }
  });

  it('supports idempotent --resume without re-executing already-completed side-effecting tool calls (HIGH-07)', async () => {
    const configDir = makeTempDir('yukt-resume-cfg-');
    const workspaceDir = makeTempDir('yukt-resume-ws-');
    const db = new Database(path.join(configDir, 'sessions.db'));
    db.initialize();

    try {
      const persistence = new SessionPersistence(db);
      const sessionId = 'sess-crash-resume';

      // Simulate a previous crashed session:
      // Assistant emitted tc_done (already completed and saved in tool_calls) + tc_pending (never ran).
      persistence.ensureSession({
        sessionId,
        workspace: workspaceDir,
        model: 'fake-model',
        status: 'active',
      });
      persistence.checkpointMessages(sessionId, [
        { role: 'user', content: 'Write a.txt and b.txt' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [
            { id: 'tc_done', name: 'write_file', arguments: { path: 'a.txt', content: 'from-initial-run' } },
            { id: 'tc_pending', name: 'write_file', arguments: { path: 'b.txt', content: 'from-resumed-run' } },
          ],
        },
      ]);
      // Side effect already happened on disk + recorded in tool_calls table
      fs.writeFileSync(path.join(workspaceDir, 'a.txt'), 'external-sentinel', 'utf8');
      persistence.recordToolCall({
        toolCall: { id: 'tc_done', name: 'write_file', arguments: { path: 'a.txt', content: 'from-initial-run' } },
        sessionId,
        output: 'Wrote a.txt (cached)',
        success: true,
        durationMs: 5,
      });

      // Verify bootstrap({ resume: sessionId }) restores messages & completedToolCalls
      const booted = await bootstrap({
        configDir,
        directory: workspaceDir,
        resume: sessionId,
        mode: 'auto',
      });
      expect(booted.resumed).toBe(true);
      expect(booted.initialMessages).toHaveLength(2);
      booted.db?.close();

      // Verify AgentRuntime skips tc_done and executes ONLY tc_pending
      harness = createTestRuntime({
        fakeModel: {
          responses: [{ content: 'Finished remaining work.' }],
        },
      });
      const spyCalls: string[] = [];
      const origExecute = harness.toolGateway.execute.bind(harness.toolGateway);
      harness.toolGateway.execute = async (name, input, toolCtx) => {
        spyCalls.push(`${name}:${JSON.stringify(input)}`);
        return origExecute(name, input, toolCtx);
      };

      const restored = persistence.loadSession(sessionId)!;
      const ctx = harness.createContext('');
      ctx.sessionId = sessionId;
      ctx.workspace = workspaceDir;
      ctx.persistence = persistence;
      ctx.completedToolCalls = restored.completedToolCalls;
      ctx.messages.splice(0, ctx.messages.length, ...restored.messages);

      const res = await harness.runtime.runAgent(createDummyAgent(), ctx);

      expect(res.status).toBe('completed');
      expect(spyCalls).toHaveLength(1);
      expect(spyCalls[0]).toContain('b.txt');
      // Sentinel on a.txt proves write_file was NOT re-executed for tc_done
      expect(fs.readFileSync(path.join(workspaceDir, 'a.txt'), 'utf8')).toBe('external-sentinel');
      expect(fs.readFileSync(path.join(workspaceDir, 'b.txt'), 'utf8')).toBe('from-resumed-run');
    } finally {
      db.close();
    }
  });

  it('creates safe git snapshots before first modifying tool without touching HEAD/commits, supports /diff and /undo, and degrades gracefully in non-git dirs', async () => {
    // 1. Git repository workspace
    const gitWs = makeTempDir('yukt-git-undo-');
    execFileSync('git', ['init'], { cwd: gitWs });
    execFileSync('git', ['config', 'user.email', 'test@yukt.dev'], { cwd: gitWs });
    execFileSync('git', ['config', 'user.name', 'Yukt Test'], { cwd: gitWs });
    fs.writeFileSync(path.join(gitWs, 'tracked.txt'), 'v1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: gitWs });
    execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: gitWs });
    const headBefore = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: gitWs, encoding: 'utf8' }).trim();

    harness = createTestRuntime({
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'w1', name: 'write_file', arguments: { path: 'tracked.txt', content: 'v2\n' } },
              { id: 'w2', name: 'write_file', arguments: { path: 'created.txt', content: 'new-file\n' } },
            ],
          },
          { content: 'Edited workspace.' },
        ],
      },
    });
    const gitSnapshots = new WorkspaceSnapshotManager('sess-git', gitWs);
    const gitCtx = harness.createContext('Edit files in git repo');
    gitCtx.workspace = gitWs;
    gitCtx.snapshotManager = gitSnapshots;

    const gitRes = await harness.runtime.runAgent(createDummyAgent(), gitCtx);
    expect(gitRes.status).toBe('completed');

    // HEAD commit untouched (no commit created, never needs git reset --soft HEAD~1)
    const headAfter = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: gitWs, encoding: 'utf8' }).trim();
    expect(headAfter).toBe(headBefore);
    expect(execFileSync('git', ['status', '--short'], { cwd: gitWs, encoding: 'utf8' })).toContain('created.txt');

    const diffOut = await gitSnapshots.diffSinceStart();
    expect(diffOut).toContain('tracked.txt');
    expect(diffOut).toContain('created.txt');

    const undoRes = await gitSnapshots.restoreLastSnapshot();
    expect(undoRes.restored).toBe(true);
    expect(fs.readFileSync(path.join(gitWs, 'tracked.txt'), 'utf8')).toBe('v1\n');
    expect(fs.existsSync(path.join(gitWs, 'created.txt'))).toBe(false);
    expect(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: gitWs, encoding: 'utf8' }).trim()).toBe(headBefore);

    harness.cleanup();
    harness = undefined;

    // 2. Non-git workspace graceful fallback
    const plainWs = makeTempDir('yukt-nongit-');
    const plainCfg = makeTempDir('yukt-nongit-cfg-');
    fs.writeFileSync(path.join(plainWs, 'app.txt'), 'original\n', 'utf8');

    const warnings: string[] = [];
    const nonGitSnapshots = new WorkspaceSnapshotManager('sess-nongit', plainWs, {
      configDir: plainCfg,
      onWarn: (w) => warnings.push(w),
    });

    harness = createTestRuntime({
      fakeModel: {
        responses: [
          {
            toolCalls: [
              { id: 'ng1', name: 'write_file', arguments: { path: 'app.txt', content: 'updated\n' } },
              { id: 'ng2', name: 'write_file', arguments: { path: 'extra.txt', content: 'temp\n' } },
            ],
          },
          { content: 'Edited plain dir.' },
        ],
      },
    });
    const plainCtx = harness.createContext('Edit non-git files');
    plainCtx.workspace = plainWs;
    plainCtx.snapshotManager = nonGitSnapshots;

    const plainRes = await harness.runtime.runAgent(createDummyAgent(), plainCtx);
    expect(plainRes.status).toBe('completed');
    expect(warnings.some((w) => w.toLowerCase().includes('not a git repository'))).toBe(true);
    expect(await nonGitSnapshots.diffSinceStart()).toContain('app.txt');

    const plainUndo = await nonGitSnapshots.restoreLastSnapshot();
    expect(plainUndo.restored).toBe(true);
    expect(fs.readFileSync(path.join(plainWs, 'app.txt'), 'utf8')).toBe('original\n');
    expect(fs.existsSync(path.join(plainWs, 'extra.txt'))).toBe(false);

    // 3. Git snapshot works even when runner has no global git user.name/user.email
    const prevGlobalGitCfg = process.env.GIT_CONFIG_GLOBAL;
    const emptyGitCfg = path.join(plainCfg, 'empty.gitconfig');
    fs.writeFileSync(emptyGitCfg, '', 'utf8');
    process.env.GIT_CONFIG_GLOBAL = emptyGitCfg;
    try {
      const noIdentityGitWs = makeTempDir('yukt-git-noident-');
      execFileSync('git', ['init'], { cwd: noIdentityGitWs, stdio: 'pipe' });
      fs.writeFileSync(path.join(noIdentityGitWs, 'file.txt'), 'before\n', 'utf8');
      const noIdentSnaps = new WorkspaceSnapshotManager('sess-noident', noIdentityGitWs);
      const snapRes = await noIdentSnaps.prepareBeforeToolCall('write_file', { path: 'file.txt' });
      expect(snapRes.created).toBe(true);
      expect(snapRes.isGit).toBe(true);
    } finally {
      if (prevGlobalGitCfg === undefined) {
        delete process.env.GIT_CONFIG_GLOBAL;
      } else {
        process.env.GIT_CONFIG_GLOBAL = prevGlobalGitCfg;
      }
    }
  });

  it('tracks USD cost, flags unknown model pricing instead of 0, shows $0 for Ollama/local, and enforces maxCostUsd', async () => {
    // 1. Ollama local -> $0 known
    harness = createTestRuntime({
      fakeModel: {
        id: 'ollama',
        modelId: 'llama3.2:latest',
        costTier: 'local',
        responses: [{ content: 'local ok', usage: { inputTokens: 5000, outputTokens: 1000, totalTokens: 6000 } }],
      },
    });
    const ollamaRes = await harness.run('hi');
    expect(ollamaRes.costKnown).toBe(true);
    expect(ollamaRes.costUsd).toBe(0);
    harness.cleanup();

    // 2. Unknown proprietary model -> costKnown: false, costUsd: null (not 0 silently)
    harness = createTestRuntime({
      fakeModel: {
        id: 'custom-cloud',
        modelId: 'unlisted-expensive-model-v9',
        costTier: 'high',
        responses: [{ content: 'custom ok', usage: { inputTokens: 5000, outputTokens: 1000, totalTokens: 6000 } }],
      },
    });
    const unknownRes = await harness.run('hi');
    expect(unknownRes.costKnown).toBe(false);
    expect(unknownRes.costUsd).toBeNull();
    harness.cleanup();

    // 3. Known pricing + maxCostUsd enforcement
    harness = createTestRuntime({
      budgetLimits: { maxAgentIterations: 10, maxToolCalls: 10, maxCostUsd: 0.001 },
      fakeModel: {
        id: 'openai',
        modelId: 'gpt-4o',
        costTier: 'high',
        responses: [
          {
            // 1000 * $2.5/1M + 500 * $10/1M = $0.0025 + $0.005 = $0.0075 > $0.001
            content: 'Too expensive',
            usage: { inputTokens: 1000, outputTokens: 500, totalTokens: 1500 },
          },
        ],
      },
    });
    const budgetRes = await harness.run('Do expensive work');
    expect(budgetRes.status).toBe('budget_exceeded');
    expect(budgetRes.error?.toLowerCase()).toContain('cost budget');
  });

  it('writes redacted JSONL traces with llm_call, tool_call, policy_decision, budget_event, and fallback events plus stable toolCallId (MED-02)', async () => {
    const configDir = makeTempDir('yukt-trace-cfg-');
    const sessionId = 'sess-trace-1';
    const traceLogger = new SessionTraceLogger(sessionId, configDir);

    const primary = new FakeModel({
      id: 'primary-p',
      modelId: 'primary-m',
      failures: {
        1: { kind: '500', message: 'Primary stream failed with secret sk-ant-api03-secretsecret1234567890' },
        2: { kind: '500', message: 'Primary generate failed with secret sk-ant-api03-secretsecret1234567890' },
      },
    });
    const backup = new FakeModel({
      id: 'openai',
      modelId: 'gpt-4o-mini',
      costTier: 'low',
      responses: [
        {
          toolCalls: [
            { id: 'stable_id_1', name: 'read_file', arguments: { path: 'notes.txt' } },
            { id: 'stable_id_2', name: 'read_file', arguments: { path: 'missing.txt' } },
          ],
          usage: { inputTokens: 200, outputTokens: 100, totalTokens: 300 },
        },
        {
          content: 'Done',
          usage: { inputTokens: 250, outputTokens: 50, totalTokens: 300 },
        },
      ],
    });

    const registry = new ProviderRegistry();
    registry.register(primary);
    registry.register(backup);
    const modelRegistry = new ModelRegistry();
    await modelRegistry.refreshFromProviders(registry);
    const modelRouter = new ModelRouter(modelRegistry, registry);

    harness = createTestRuntime({
      workspaceFiles: { 'notes.txt': 'hello secret token sk-ant-api03-abcdefghijklmnopqrstuv' },
      budgetLimits: { maxAgentIterations: 1, maxToolCalls: 10 },
    });
    const events: YuktEvent[] = [];
    harness.eventBus.onAny((ev) => {
      events.push(ev);
      traceLogger.handleEvent(ev);
    });

    const ctx = harness.createContext('Trace test');
    ctx.sessionId = sessionId;
    ctx.provider = primary;
    ctx.model = primary.getModelInfo();
    ctx.modelRouter = modelRouter;
    ctx.fallbackModels = ['gpt-4o-mini'];
    ctx.traceLogger = traceLogger;

    const res = await harness.runtime.runAgent(createDummyAgent(), ctx);
    // Iteration 1 succeeds with 2 tool calls; iteration 2 hits maxAgentIterations=1 -> budget_exceeded
    expect(res.status).toBe('budget_exceeded');

    // Verify MED-02: stable toolCallId carried from tool.started to tool.completed/tool.failed
    const startedIds = events
      .filter((e): e is Extract<YuktEvent, { type: 'tool.started' }> => e.type === 'tool.started')
      .map((e) => e.toolCallId);
    const finishedIds = events
      .filter(
        (e): e is Extract<YuktEvent, { type: 'tool.completed' | 'tool.failed' }> =>
          e.type === 'tool.completed' || e.type === 'tool.failed',
      )
      .map((e) => e.toolCallId);
    expect(startedIds).toEqual(['stable_id_1', 'stable_id_2']);
    expect(finishedIds).toEqual(['stable_id_1', 'stable_id_2']);

    // Verify JSONL trace contents + redaction
    const traceFile = traceLogger.getTracePath();
    expect(fs.existsSync(traceFile)).toBe(true);
    const rawTrace = fs.readFileSync(traceFile, 'utf8');
    expect(rawTrace).not.toContain('sk-ant-api03-');

    const records = rawTrace
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line) as { event: string; latencyMs?: number });
    const eventNames = new Set(records.map((r) => r.event));
    expect(eventNames.has('fallback')).toBe(true);
    expect(eventNames.has('llm_call')).toBe(true);
    expect(eventNames.has('tool_call')).toBe(true);
    expect(eventNames.has('policy_decision')).toBe(true);
    expect(eventNames.has('budget_event')).toBe(true);
    expect(records.some((r) => r.event === 'llm_call' && typeof r.latencyMs === 'number')).toBe(true);
  });
});
