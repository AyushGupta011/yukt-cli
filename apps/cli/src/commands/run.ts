import path from 'path';
import { SupervisorAgent } from '@yukt/agents';
import { AgentStatus, BudgetExceededReason, TokenUsage } from '@yukt/shared';
import { bootstrap } from '../bootstrap/index.js';

export interface HeadlessRunOptions {
  model?: string;
  provider?: string;
  free?: boolean;
  resume?: string | boolean;
  mode?: string;
  yes?: boolean;
  trust?: boolean;
  sandbox?: boolean;
  maxSteps?: number;
  maxCost?: number;
  json?: boolean;
  debug?: boolean;
  directory?: string;
  configDir?: string;
}

export interface HeadlessRunResult {
  status: AgentStatus;
  reason?: BudgetExceededReason;
  used?: number;
  limit?: number;
  resumeSessionId?: string;
  finalMessage: string;
  steps: number;
  tokens: TokenUsage;
  cost: {
    usd: number | null;
    known: boolean;
  };
  sessionId: string;
  tracePath: string;
  changedFiles: string[];
  error?: string;
}

export function statusToExitCode(status: AgentStatus): number {
  switch (status) {
    case 'completed':
      return 0;
    case 'budget_exceeded':
      return 2;
    case 'cancelled':
      return 130;
    default:
      return 1;
  }
}

export async function executeHeadlessRun(
  task: string,
  options: HeadlessRunOptions,
): Promise<{ result: HeadlessRunResult; exitCode: number }> {
  const dir = options.directory ? path.resolve(options.directory) : process.cwd();
  const app = await bootstrap({
    ...options,
    directory: dir,
    json: true,
    headless: true,
  });

  const controller = new AbortController();
  const onSigInt = () => controller.abort();
  const onSigTerm = () => controller.abort();
  process.on('SIGINT', onSigInt);
  process.on('SIGTERM', onSigTerm);

  try {
    const available = await app.providerRegistry.getAvailable();
    if (available.length === 0) {
      return {
        exitCode: 1,
        result: {
          status: 'failed',
          finalMessage: '',
          steps: 0,
          tokens: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          cost: { usd: null, known: false },
          sessionId: app.sessionId,
          tracePath: app.tracePath,
          changedFiles: [],
          error: 'No LLM providers available.',
        },
      };
    }

    const supervisor = app.agents.get('supervisor') as SupervisorAgent | undefined;
    if (!supervisor) {
      return {
        exitCode: 1,
        result: {
          status: 'failed',
          finalMessage: '',
          steps: 0,
          tokens: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          cost: { usd: null, known: false },
          sessionId: app.sessionId,
          tracePath: app.tracePath,
          changedFiles: [],
          error: 'Internal error: supervisor agent not found.',
        },
      };
    }

    const onPermissionRequest = async () =>
      options.yes || options.mode === 'auto' ? ('allow' as const) : ('deny' as const);

    const agentContext = await app.createAgentContext(
      task,
      controller.signal,
      () => {},
      onPermissionRequest,
    );

    const runResult = await supervisor.execute(agentContext);
    const finalMessage = app.safetyLayer.validateOutput(runResult.output || '');
    const safeError = runResult.error ? app.safetyLayer.validateOutput(runResult.error) : undefined;
    const effectiveStatus: AgentStatus =
      controller.signal.aborted && runResult.status !== 'cancelled' ? 'cancelled' : runResult.status;

    const budgetDetails = runResult.budgetExceeded;
    const payload: HeadlessRunResult = {
      status: effectiveStatus,
      ...(effectiveStatus === 'budget_exceeded'
        ? {
            reason: budgetDetails?.reason ?? 'budget',
            used: budgetDetails?.used ?? (runResult.steps ?? 0),
            limit: budgetDetails?.limit,
            resumeSessionId: app.sessionId,
          }
        : {}),
      finalMessage,
      steps: runResult.steps ?? 0,
      tokens: runResult.tokensUsed,
      cost: {
        usd: runResult.costUsd ?? null,
        known: runResult.costKnown ?? false,
      },
      sessionId: app.sessionId,
      tracePath: app.tracePath,
      changedFiles: runResult.filesChanged,
      ...(safeError ? { error: safeError } : {}),
    };

    return {
      result: payload,
      exitCode: statusToExitCode(effectiveStatus),
    };
  } finally {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    await app.shutdown();
  }
}

export async function runHeadlessCommand(
  task: string,
  options: HeadlessRunOptions,
): Promise<void> {
  try {
    const { result, exitCode } = await executeHeadlessRun(task, options);
    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      if (result.finalMessage) {
        console.log(result.finalMessage);
      }
      if (result.error) {
        console.error(`[yukt] ${result.status}: ${result.error}`);
      }
      console.log(
        `\nStatus: ${result.status} | Steps: ${result.steps} | Tokens: ${result.tokens.totalTokens} | Cost: ${
          result.cost.known && result.cost.usd !== null ? `$${result.cost.usd.toFixed(4)}` : 'unknown'
        } | Session: ${result.sessionId}`,
      );
    }
    process.exit(exitCode);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            status: 'failed',
            finalMessage: '',
            steps: 0,
            tokens: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
            cost: { usd: null, known: false },
            sessionId: '',
            tracePath: '',
            changedFiles: [],
            error: msg,
          },
          null,
          2,
        ),
      );
    } else {
      console.error(`[yukt] Run failed: ${msg}`);
    }
    process.exit(1);
  }
}
