import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentContext, AgentRuntime } from '../../packages/core/src/index.js';
import { ContextBuilder, ContextMemory } from '../../packages/context/src/index.js';
import { FakeModel } from '../../packages/models/src/index.js';
import {
  BudgetEnforcer,
  CommandClassifier,
  InputSafetyFilter,
  OutputSafetyFilter,
  PromptInjectionDetector,
  SafetyLayer,
  SecretDetector,
  WorkspaceGuard,
} from '../../packages/safety/src/index.js';
import { EventBus } from '../../packages/shared/src/index.js';
import {
  createDefaultTools,
  DefaultPermissionManager,
  PolicyEngine,
  ToolGateway,
} from '../../packages/tools/src/index.js';

describe('Active wall-time budget tracking (model + active tool only)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it('excludes 30-minute idle gaps, approval prompts, and continue prompts from active wall-time cap', async () => {
    let virtualNow = 10_000_000;
    const clock = () => virtualNow;

    const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-walltime-'));
    tempDirs.push(workspaceDir);
    fs.writeFileSync(path.join(workspaceDir, 'hello.txt'), 'hello\n', 'utf8');

    const policyEngine = PolicyEngine.fromWorkspace({ workspaceDir, trustedDirectory: false });
    const enforcer = new BudgetEnforcer(
      { maxAgentIterations: 2, maxToolCalls: 20, maxTimeMs: 5_000 },
      clock,
    );
    const safety = new SafetyLayer(
      new InputSafetyFilter(),
      new OutputSafetyFilter(new SecretDetector()),
      new CommandClassifier(),
      new WorkspaceGuard(workspaceDir),
      new PromptInjectionDetector(),
      enforcer,
    );
    const toolGateway = new ToolGateway(policyEngine, safety);
    for (const tool of createDefaultTools(policyEngine)) {
      toolGateway.register(tool);
    }

    const origGatewayExec = toolGateway.execute.bind(toolGateway);
    toolGateway.execute = async (name, input, ctx) => {
      const res = await origGatewayExec(name, input, ctx);
      // Simulate 500ms of active tool work AFTER approval resolved
      virtualNow += 500;
      return res;
    };

    const eventBus = new EventBus();
    const runtime = new AgentRuntime(toolGateway, eventBus);
    const messages: AgentContext['messages'] = [];
    const contextBuilder = new ContextBuilder(50_000);
    const memory = new ContextMemory();

    const fakeModel = new FakeModel({
      responses: [
        // Task 1 (2 model calls + 1 tool): 2*500 + 500 = 1500ms active
        {
          toolCalls: [
            {
              id: 'w1',
              name: 'write_file',
              arguments: { path: 'created.txt', content: 'ok' },
            },
          ],
        },
        { content: 'Task 1 complete.' },
        // Task 2 (2 tool iterations hits maxAgentIterations=2, continues +20, finishes): 3*500 + 2*500 = 2500ms active
        {
          toolCalls: [{ id: 'r1', name: 'read_file', arguments: { path: 'hello.txt' } }],
        },
        {
          toolCalls: [{ id: 'r2', name: 'read_file', arguments: { path: 'hello.txt' } }],
        },
        { content: 'Task 2 complete after continue prompt.' },
        // Task 3: pushes active time over 5000ms (4000ms + 500ms model + 500ms tool + 500ms model = 5500ms > 5000ms)
        {
          toolCalls: [{ id: 'r3', name: 'read_file', arguments: { path: 'hello.txt' } }],
        },
        { content: 'Should exceed wall-time cap.' },
      ],
    });

    // Advance virtual clock on every model call (1000ms for Task 1/2, 3000ms for Task 3)
    const origStream = fakeModel.stream.bind(fakeModel);
    fakeModel.stream = async function* (req) {
      // Last call (when Task 3 starts after 4200ms active) adds 1500ms -> 5700ms > 5000ms
      virtualNow += 500;
      yield* origStream(req);
    };

    const permissions = new DefaultPermissionManager(
      async () => {
        // User takes 5 minutes to approve write_file -> MUST NOT consume active wall-time
        virtualNow += 5 * 60 * 1000;
        return 'allow';
      },
      'ask',
      'ask',
    );

    const makeCtx = (prompt: string): AgentContext => {
      safety.resetTaskBudget();
      messages.push({ role: 'user', content: prompt });
      return {
        sessionId: 'sess-walltime',
        userRequest: prompt,
        taskState: { status: 'pending', filesChanged: [], debugAttempts: 0 },
        workspace: workspaceDir,
        toolGateway,
        provider: fakeModel,
        model: fakeModel.getModelInfo(),
        safety,
        memory,
        contextBuilder,
        mode: 'ask',
        signal: new AbortController().signal,
        limits: {
          maxToolCalls: 20,
          maxAgentIterations: 1,
          maxRuntimeSeconds: 5,
          maxFilesChanged: 50,
          maxCommandRuntimeMs: 60000,
          maxNetworkRequests: 50,
        },
        messages,
        permissions,
        logger: {
          debug: () => {},
          info: () => {},
          warn: () => {},
          error: () => {},
          child: function () {
            return this;
          },
        },
        onEvent: (e) => eventBus.emit(e),
        onStream: () => {},
      };
    };

    const dummyAgent = {
      id: 'supervisor',
      name: 'Supervisor',
      description: 'test',
      execute: async () => {
        throw new Error('unused');
      },
    };

    // Task 1: 2 model calls (1000ms) + 1 tool exec (500ms) + 5min approval pause = 1500ms active
    const ctx1 = makeCtx('Write created.txt');
    const res1 = await runtime.runAgent(dummyAgent, ctx1);
    expect(res1.status).toBe('completed');
    expect(enforcer.getActiveTimeMs()).toBe(1_500);

    // 30-minute idle gap between user turns -> MUST NOT consume wall-time cap!
    virtualNow += 30 * 60 * 1000;
    expect(enforcer.getActiveTimeMs()).toBe(1_500);

    // Task 2: 2 tool iterations (1000ms + 1000ms), hits limit 2/2, waits 10 min on continue prompt, then finishes (+500ms) = 4000ms total active
    const ctx2 = makeCtx('Read hello.txt twice');
    ctx2.onIterationLimitReached = async () => {
      virtualNow += 10 * 60 * 1000;
      return true;
    };
    const res2 = await runtime.runAgent(dummyAgent, ctx2);
    expect(res2.status).toBe('completed');
    expect(enforcer.getActiveTimeMs()).toBe(4_000);

    // Task 3: model (500ms) + tool (500ms) + model (500ms) = 5500ms > 5000ms -> stops with budget_exceeded (time)
    const ctx3 = makeCtx('One more task');
    const res3 = await runtime.runAgent(dummyAgent, ctx3);
    expect(res3.status).toBe('budget_exceeded');
    expect(res3.budgetExceeded?.reason).toBe('time');
  });
});
