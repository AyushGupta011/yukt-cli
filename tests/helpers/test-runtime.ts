import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Agent, AgentContext, AgentRuntime } from '../../packages/core/src/index.js';
import { ContextBuilder, ContextMemory } from '../../packages/context/src/index.js';
import { FakeModel, FakeModelOptions } from '../../packages/models/src/index.js';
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
import {
  AgentResult,
  DEFAULT_MAX_AGENT_ITERATIONS,
  EventBus,
  ExecutionMode,
} from '../../packages/shared/src/index.js';
import {
  AutoPermissionManager,
  createDefaultTools,
  PermissionManager,
  PolicyEngine,
  ToolGateway,
} from '../../packages/tools/src/index.js';
import type { LimitsConfig } from '../../packages/config/src/index.js';

export interface TestRuntimeOptions {
  fakeModel?: FakeModelOptions;
  permissions?: PermissionManager;
  mode?: ExecutionMode;
  limits?: Partial<LimitsConfig>;
  maxContextTokens?: number;
  budgetLimits?: {
    maxToolCalls?: number;
    maxAgentIterations?: number;
    maxTimeMs?: number;
    maxTokens?: number;
    maxCostUsd?: number;
  };
  workspaceDir?: string;
  trustedDirectory?: boolean;
  workspaceFiles?: Record<string, string>;
}

export interface TestRuntime {
  runtime: AgentRuntime;
  fakeModel: FakeModel;
  workspaceDir: string;
  toolGateway: ToolGateway;
  policyEngine: PolicyEngine;
  safety: SafetyLayer;
  eventBus: EventBus;
  permissions: PermissionManager;
  createContext: (userRequest: string, signal?: AbortSignal) => AgentContext;
  run: (userRequest: string, signal?: AbortSignal) => Promise<AgentResult>;
  cleanup: () => void;
}

export function createTestRuntime(options: TestRuntimeOptions = {}): TestRuntime {
  const ownsWorkspace = !options.workspaceDir;
  const workspaceDir = options.workspaceDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-test-'));

  if (options.workspaceFiles) {
    for (const [relPath, content] of Object.entries(options.workspaceFiles)) {
      const fullPath = path.join(workspaceDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, 'utf8');
    }
  }

  const limits: LimitsConfig = {
    maxToolCalls: 100,
    maxAgentIterations: DEFAULT_MAX_AGENT_ITERATIONS,
    maxRuntimeSeconds: 1800,
    maxFilesChanged: 50,
    maxCommandRuntimeMs: 60000,
    maxNetworkRequests: 50,
    ...options.limits,
  };

  const budgetEnforcer = new BudgetEnforcer(
    options.budgetLimits ?? {
      maxToolCalls: limits.maxToolCalls,
      maxAgentIterations: limits.maxAgentIterations,
      maxTimeMs: limits.maxRuntimeSeconds * 1000,
    },
  );

  const safety = new SafetyLayer(
    new InputSafetyFilter(),
    new OutputSafetyFilter(new SecretDetector()),
    new CommandClassifier(),
    new WorkspaceGuard(workspaceDir),
    new PromptInjectionDetector(),
    budgetEnforcer,
  );

  const fakeModel = new FakeModel(options.fakeModel);
  const policyEngine = new PolicyEngine({ trustedDirectory: options.trustedDirectory });
  const toolGateway = new ToolGateway(policyEngine, safety);
  for (const tool of createDefaultTools(policyEngine)) {
    toolGateway.register(tool);
  }

  const eventBus = new EventBus();
  const runtime = new AgentRuntime(toolGateway, eventBus);
  const permissions: PermissionManager = options.permissions ?? new AutoPermissionManager();

  const createContext = (userRequest: string, signal?: AbortSignal): AgentContext => {
    const controller = new AbortController();
    const effectiveSignal = signal ?? controller.signal;
    const contextBuilder = new ContextBuilder(options.maxContextTokens ?? 50000);
    const memory = new ContextMemory();

    return {
      sessionId: 'test-session',
      userRequest,
      taskState: {
        status: 'pending',
        filesChanged: [],
        debugAttempts: 0,
      },
      workspace: workspaceDir,
      toolGateway,
      provider: fakeModel,
      model: fakeModel.getModelInfo(),
      safety,
      memory,
      contextBuilder,
      mode: options.mode ?? 'auto',
      signal: effectiveSignal,
      limits,
      messages: [{ role: 'user', content: userRequest }],
      permissions,
      logger: console,
      onEvent: (event) => eventBus.emit(event),
      onStream: () => {},
    };
  };

  const testAgent: Agent = {
    id: 'test-agent',
    name: 'Test Agent',
    description: 'Integration test agent',
    execute: (ctx) => runtime.runAgent(testAgent, ctx),
  };

  const run = async (userRequest: string, signal?: AbortSignal): Promise<AgentResult> => {
    const ctx = createContext(userRequest, signal);
    return runtime.runAgent(testAgent, ctx);
  };

  const cleanup = (): void => {
    if (ownsWorkspace) {
      fs.rmSync(workspaceDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  };

  return {
    runtime,
    fakeModel,
    workspaceDir,
    toolGateway,
    policyEngine,
    safety,
    eventBus,
    permissions,
    createContext,
    run,
    cleanup,
  };
}
