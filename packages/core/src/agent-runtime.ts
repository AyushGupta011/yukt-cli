import { randomUUID } from 'crypto';
import { PermissionManager, ToolGateway } from '@yukt/tools';
import { calculateModelCost } from '@yukt/config';
import {
  ToolDefinition,
  GenerateRequest,
  GenerateResponse,
  LLMProvider,
  runWithRetryObserver,
} from '@yukt/models';
import { compactMessages, CompactResult, countMessagesTokens, countTokens } from '@yukt/context';
import {
  AgentResult,
  BudgetExceededDetails,
  BudgetExceededError,
  BudgetExceededReason,
  CancellationError,
  DEFAULT_ITERATION_EXTENSION,
  Message,
  TodoItem,
  ToolCall,
} from '@yukt/shared';
import { AgentContext, Agent, EventBus, IterationLimitPromptInfo } from './types.js';
import { zodSchemaToJsonSchema } from './schema-utils.js';

const PARALLEL_SAFE_TOOLS = new Set([
  'read_file',
  'list_directory',
  'search_files',
  'search_code',
]);

function wrapPermissionsForActiveTimer(
  permissions: PermissionManager,
  safety: AgentContext['safety'],
): PermissionManager {
  return {
    check: async (tool, input, opts) => {
      safety.pauseActiveTime();
      try {
        return await permissions.check(tool, input, opts);
      } finally {
        safety.resumeActiveTime();
      }
    },
    requestPermission: async (tool, input, description) => {
      safety.pauseActiveTime();
      try {
        return await permissions.requestPermission(tool, input, description);
      } finally {
        safety.resumeActiveTime();
      }
    },
    grantForSession: (toolName) => permissions.grantForSession(toolName),
    isGrantedForSession: (toolName) => permissions.isGrantedForSession(toolName),
    setInjectionTainted: (tainted) => permissions.setInjectionTainted?.(tainted),
    isInjectionTainted: () => permissions.isInjectionTainted?.() ?? false,
  };
}

function limitNameToReason(limitName: string): BudgetExceededReason {
  switch (limitName) {
    case 'maxAgentIterations':
      return 'iterations';
    case 'maxToolCalls':
      return 'tool_calls';
    case 'maxCostUsd':
      return 'cost';
    case 'maxTimeMs':
      return 'time';
    case 'maxTokens':
      return 'tokens';
    default:
      return 'budget';
  }
}

function summarizeToolCallsAction(toolCalls: ToolCall[]): string {
  const parts = toolCalls.slice(0, 3).map((tc) => {
    const args = (tc.arguments ?? {}) as Record<string, unknown>;
    const target =
      (typeof args.path === 'string' && args.path) ||
      (typeof args.command === 'string' && args.command.slice(0, 40)) ||
      (typeof args.pattern === 'string' && args.pattern) ||
      (typeof args.action === 'string' && args.action) ||
      '';
    return target ? `${tc.name}(${target})` : tc.name;
  });
  const suffix = toolCalls.length > 3 ? ` (+${toolCalls.length - 3} more)` : '';
  return `${parts.join(', ')}${suffix}`;
}

function formatProgressSummary(params: {
  used: number;
  limit: number;
  filesChanged: string[];
  todos: TodoItem[];
  lastAction: string;
}): string {
  const filesLine =
    params.filesChanged.length > 0
      ? `Files changed (${params.filesChanged.length}): ${params.filesChanged.join(', ')}`
      : 'Files changed: none';
  const doneCount = params.todos.filter((t) => t.status === 'completed').length;
  const todoLine =
    params.todos.length > 0
      ? `Todos (${doneCount}/${params.todos.length} completed): ${params.todos
          .map((t) => `[${t.status}] ${t.content}`)
          .join('; ')}`
      : 'Todos: none';
  return [
    `Iteration limit reached (${params.used}/${params.limit} iterations). Progress so far:`,
    `- ${filesLine}`,
    `- ${todoLine}`,
    `- Last action: ${params.lastAction}`,
  ].join('\n');
}

function getPendingTailToolCalls(messages: Message[]): ToolCall[] {
  let lastAssistantIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === 'user') return [];
    if (msg.role === 'assistant') {
      lastAssistantIdx = i;
      break;
    }
  }
  if (lastAssistantIdx < 0) return [];
  const assistantMsg = messages[lastAssistantIdx];
  if (!assistantMsg?.toolCalls || assistantMsg.toolCalls.length === 0) return [];

  const completedIds = new Set<string>();
  for (let i = lastAssistantIdx + 1; i < messages.length; i++) {
    const m = messages[i];
    if (m?.role === 'tool' && m.toolCallId) {
      completedIds.add(m.toolCallId);
    }
  }
  return assistantMsg.toolCalls.filter((tc) => !completedIds.has(tc.id));
}

async function resolveSummarizer(
  context: AgentContext,
): Promise<{ provider: LLMProvider; modelId: string }> {
  if (context.summaryProvider) {
    return {
      provider: context.summaryProvider,
      modelId: context.contextConfig?.summaryModel || context.summaryProvider.id,
    };
  }
  if (context.modelRouter) {
    try {
      const routed = await context.modelRouter.route({
        taskComplexity: 'simple',
        requiresTools: false,
        requiresStreaming: false,
        requiresVision: false,
        preferredModel: context.contextConfig?.summaryModel,
        freeMode: false,
      });
      return { provider: routed.provider, modelId: routed.model.id };
    } catch {
      // Fall back to active provider below
    }
  }
  return {
    provider: context.provider,
    modelId: context.contextConfig?.summaryModel || context.model.id,
  };
}

export async function compactAgentContext(
  context: AgentContext,
  eventBus: EventBus,
  force = false,
): Promise<CompactResult> {
  const maxTokens = context.contextConfig?.maxTokens ?? context.contextBuilder.getMaxTokens();
  const thresholdRatio = context.contextConfig?.compactThresholdRatio ?? 0.8;
  const keepRecentMessages = context.contextConfig?.keepRecentMessages ?? 6;
  const systemPrompt = context.contextBuilder.build();

  const compacted = await compactMessages({
    messages: context.messages,
    systemPrompt,
    maxTokens,
    thresholdRatio,
    keepRecentMessages,
    model: context.model.id,
    force,
    previousSummary: context.contextBuilder.getSummary(),
    summarize: async (olderMessages, previousSummary) => {
      try {
        const { provider, modelId } = await resolveSummarizer(context);
        const transcript = olderMessages
          .map((m) => {
            const toolInfo = m.toolCalls?.length
              ? ` [toolCalls: ${m.toolCalls.map((t) => t.name).join(', ')}]`
              : '';
            const callId = m.toolCallId ? ` [toolCallId=${m.toolCallId}]` : '';
            return `${m.role.toUpperCase()}${callId}${toolInfo}: ${m.content}`;
          })
          .join('\n');
        const res = await provider.generate({
          model: modelId,
          messages: [
            {
              role: 'system',
              content:
                'Summarize the earlier conversation turns concisely. Preserve file paths, edits made, key decisions, errors, and open next steps.',
            },
            {
              role: 'user',
              content: previousSummary
                ? `${previousSummary}\n\nNewer turns:\n${transcript}`
                : transcript,
            },
          ],
          maxTokens: 512,
          signal: context.signal,
        });
        if (res.content.trim()) {
          return res.content.trim();
        }
      } catch {
        // Fallback summary below if model summarization fails
      }
      return olderMessages
        .filter((m) => m.role === 'user' || m.role === 'assistant')
        .slice(-8)
        .map((m) => `${m.role}: ${m.content.slice(0, 120)}`)
        .join('\n');
    },
  });

  if (compacted.compacted) {
    if (compacted.summary !== undefined) {
      context.contextBuilder.setSummary(compacted.summary);
    }
    context.messages.splice(0, context.messages.length, ...compacted.messages);
  }

  const nextSystemTokens = context.contextBuilder.getTokenCount();
  const nextHistoryTokens = countMessagesTokens(context.messages, context.model.id);

  eventBus.emit({
    type: 'context.updated',
    sessionId: context.sessionId,
    systemTokens: nextSystemTokens,
    historyTokens: nextHistoryTokens,
    totalTokens: nextSystemTokens + nextHistoryTokens,
    maxTokens,
    compacted: compacted.compacted,
    timestamp: new Date(),
  });

  return compacted;
}

export class AgentRuntime {
  constructor(
    private toolGateway: ToolGateway,
    private eventBus: EventBus,
  ) {}

  private checkpointSession(context: AgentContext): void {
    context.persistence?.checkpointMessages(context.sessionId, context.messages, {
      summary: context.contextBuilder.getSummary(),
      initialSnapshotRef: context.snapshotManager?.getInitialSnapshotRef(),
      todos: context.todos,
    });
  }

  async runAgent(agent: Agent, context: AgentContext): Promise<AgentResult> {
    const startTime = Date.now();
    context.safety.enableActiveTimeTracking();
    const runId = context.agentRunId || randomUUID();
    this.eventBus.emit({
      type: 'agent.started',
      agentId: agent.id,
      agentName: agent.name,
      sessionId: context.sessionId,
      timestamp: new Date()
    });

    context.persistence?.ensureSession({
      sessionId: context.sessionId,
      workspace: context.workspace,
      model: context.model.id,
      status: 'active',
    });
    context.persistence?.startRun({
      runId,
      sessionId: context.sessionId,
      agentId: agent.id,
      agentName: agent.name,
      input: context.userRequest,
    });
    this.checkpointSession(context);

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCostUsd = 0;
    let hasKnownCost = false;
    let hasUnknownCost = false;
    let toolCallsCount = 0;
    let steps = 0;
    let lastAction = 'Starting task';
    let lastReportedUsage: { tokens: number; messageCount: number } | undefined;

    const toolDefs = this.buildToolDefinitions();

    const executeLoop = async (): Promise<AgentResult> => {
      // Idempotent resume: finish any pending tool calls from a trailing interrupted assistant turn
      const pendingTail = getPendingTailToolCalls(context.messages);
      if (pendingTail.length > 0) {
        toolCallsCount += pendingTail.length;
        lastAction = context.safety.validateOutput(summarizeToolCallsAction(pendingTail));
        const resumedToolResults = await this.executeToolCalls(pendingTail, context, runId);
        context.messages.push(...resumedToolResults);
        this.checkpointSession(context);
        if (context.signal.aborted) {
          throw new CancellationError('Agent execution aborted');
        }
      }

      while (true) {
        if (context.signal.aborted) {
          throw new CancellationError('Agent execution aborted');
        }

        // Enforce iteration & session caps BEFORE starting the iteration (prevents N+1 overshoot)
        const budgetOk = context.safety.checkBeforeIteration();
        if (!budgetOk.allowed) {
          if (budgetOk.limitName === 'maxAgentIterations' && context.onIterationLimitReached) {
            const used = budgetOk.actual ?? steps;
            const limit = budgetOk.limit ?? context.limits.maxAgentIterations ?? 0;
            const filesChanged = [...context.taskState.filesChanged];
            const todos = [...(context.todos ?? [])];
            const summaryText = formatProgressSummary({
              used,
              limit,
              filesChanged,
              todos,
              lastAction,
            });
            const promptInfo: IterationLimitPromptInfo = {
              used,
              limit,
              defaultExtension: DEFAULT_ITERATION_EXTENSION,
              filesChanged,
              todos,
              lastAction,
              summaryText,
            };
            const decision = await context.onIterationLimitReached(promptInfo);
            const shouldContinue =
              typeof decision === 'boolean' ? decision : Boolean(decision?.continue);

            if (shouldContinue) {
              // Cost and wall-time caps stay session-level and are NEVER extended by continuation
              const capsAfterPrompt = context.safety.checkSessionCaps();
              if (!capsAfterPrompt.allowed) {
                this.eventBus.emit({
                  type: 'budget.event',
                  sessionId: context.sessionId,
                  limitName: capsAfterPrompt.limitName,
                  exceeded: true,
                  message: capsAfterPrompt.reason || 'Budget exceeded',
                  costUsd: totalCostUsd,
                  tokensUsed: totalInputTokens + totalOutputTokens,
                  timestamp: new Date(),
                });
                throw new BudgetExceededError(
                  capsAfterPrompt.reason || 'Budget exceeded',
                  capsAfterPrompt.limitName || 'budget',
                  capsAfterPrompt.limit ?? 0,
                  capsAfterPrompt.actual ?? 0,
                );
              }
              const extra =
                typeof decision === 'object' &&
                decision.additionalIterations !== undefined &&
                decision.additionalIterations > 0
                  ? Math.floor(decision.additionalIterations)
                  : DEFAULT_ITERATION_EXTENSION;
              const newLimit = context.safety.extendAgentIterations(extra);
              context.limits = { ...context.limits, maxAgentIterations: newLimit };
              this.eventBus.emit({
                type: 'budget.event',
                sessionId: context.sessionId,
                limitName: 'maxAgentIterations',
                exceeded: false,
                message: `Extended iteration budget by +${extra} (limit ${newLimit}).`,
                iterationsUsed: used,
                iterationsLimit: newLimit,
                toolCallsUsed: toolCallsCount,
                toolCallsLimit: context.safety.getBudgetLimits().maxToolCalls,
                timestamp: new Date(),
              });
              continue;
            }

            // User declined continuation: checkpoint cleanly and pause without hard error
            this.checkpointSession(context);
            const costKnown =
              !hasUnknownCost && (hasKnownCost || totalInputTokens + totalOutputTokens === 0);
            const finalCostUsd = hasKnownCost ? totalCostUsd : costKnown ? 0 : null;
            const durationMs = Date.now() - startTime;
            const pauseMessage = `${summaryText}\n\nPaused cleanly at ${used}/${limit} iterations. Type "continue" or run \`yukt --resume ${context.sessionId}\` to continue.`;
            const pausedResult: AgentResult = {
              agentId: agent.id,
              status: 'completed',
              pausedOnIterationLimit: true,
              output: pauseMessage,
              filesChanged,
              toolCalls: toolCallsCount,
              steps,
              tokensUsed: {
                inputTokens: totalInputTokens,
                outputTokens: totalOutputTokens,
                totalTokens: totalInputTokens + totalOutputTokens,
              },
              costUsd: finalCostUsd,
              costKnown,
              durationMs,
            };

            context.persistence?.finishRun({
              runId,
              sessionId: context.sessionId,
              status: 'paused',
              output: pauseMessage,
              tokensInput: totalInputTokens,
              tokensOutput: totalOutputTokens,
              steps,
              costUsd: finalCostUsd,
              durationMs,
              sessionStatus: 'paused',
            });

            this.eventBus.emit({
              type: 'agent.completed',
              sessionId: context.sessionId,
              agentId: agent.id,
              result: pausedResult,
              timestamp: new Date(),
            });

            return pausedResult;
          }

          this.eventBus.emit({
            type: 'budget.event',
            sessionId: context.sessionId,
            limitName: budgetOk.limitName,
            exceeded: true,
            message: budgetOk.reason || 'Budget exceeded',
            costUsd: totalCostUsd,
            tokensUsed: totalInputTokens + totalOutputTokens,
            timestamp: new Date(),
          });
          throw new BudgetExceededError(
            budgetOk.reason || 'Budget exceeded',
            budgetOk.limitName || 'budget',
            budgetOk.limit ?? 0,
            budgetOk.actual ?? 0,
          );
        }

        steps += 1;
        context.safety.recordAgentIteration();
        const iterUsageSnapshot = context.safety.getBudgetUsage();
        const iterLimitsSnapshot = context.safety.getBudgetLimits();
        this.eventBus.emit({
          type: 'budget.event',
          sessionId: context.sessionId,
          limitName: 'maxAgentIterations',
          exceeded: false,
          message: '',
          iterationsUsed: iterUsageSnapshot.agentIterations,
          iterationsLimit: iterLimitsSnapshot.maxAgentIterations ?? context.limits.maxAgentIterations,
          toolCallsUsed: iterUsageSnapshot.toolCalls,
          toolCallsLimit: iterLimitsSnapshot.maxToolCalls ?? context.limits.maxToolCalls,
          timestamp: new Date(),
        });

        const compacted = await compactAgentContext(context, this.eventBus, false);
        if (compacted.compacted) {
          lastReportedUsage = undefined;
          this.checkpointSession(context);
        }

        const systemPrompt = context.contextBuilder.build();
        const maxContextTokens =
          context.contextConfig?.maxTokens ?? context.contextBuilder.getMaxTokens();
        const systemTokens = countTokens(systemPrompt, context.model.id);
        const estimatedHistoryTokens =
          lastReportedUsage && context.messages.length >= lastReportedUsage.messageCount
            ? Math.max(0, lastReportedUsage.tokens - systemTokens) +
              countMessagesTokens(
                context.messages.slice(lastReportedUsage.messageCount),
                context.model.id,
              )
            : countMessagesTokens(context.messages, context.model.id);

        this.eventBus.emit({
          type: 'context.updated',
          sessionId: context.sessionId,
          systemTokens,
          historyTokens: estimatedHistoryTokens,
          totalTokens: systemTokens + estimatedHistoryTokens,
          maxTokens: maxContextTokens,
          timestamp: new Date(),
        });

        const buildRequest = (modelId: string): GenerateRequest => ({
          messages: [
            { role: 'system', content: systemPrompt },
            ...context.messages,
          ],
          model: modelId,
          tools: toolDefs,
          signal: context.signal,
        });

        const runSingleProvider = async (
          provider: LLMProvider,
          modelId: string,
          supportsStreaming: boolean,
        ): Promise<GenerateResponse> => {
          const req = buildRequest(modelId);
          this.eventBus.emit({
            type: 'model.request.started',
            sessionId: context.sessionId,
            provider: provider.id,
            model: modelId,
            timestamp: new Date(),
          });

          if (supportsStreaming) {
            return this.streamGenerateWithProvider(req, provider, context, (chunk) => {
              context.onStream(context.safety.validateOutput(chunk));
            });
          }
          return provider.generate(req);
        };

        const callStartTime = Date.now();
        let response: GenerateResponse;
        context.safety.beginActiveTime();
        try {
          if (context.modelRouter) {
            const initialProviderId = context.provider.id;
            const initialModelId = context.model.id;
            const fallbackResult = await context.modelRouter.executeWithFallback(
              {
                taskComplexity: 'moderate',
                requiresTools: true,
                requiresStreaming: context.model.supportsStreaming,
                requiresVision: false,
                preferredProvider: initialProviderId,
                preferredModel: initialModelId,
                fallbackModels: context.fallbackModels,
                fallbackProviders: context.fallbackProviders,
                freeMode: false,
              },
              ({ provider, model }) =>
                runSingleProvider(provider, model.id, model.supportsStreaming),
            );

            for (const attempt of fallbackResult.fallbacks) {
              this.eventBus.emit({
                type: 'model.request.failed',
                sessionId: context.sessionId,
                provider: attempt.provider,
                model: attempt.model,
                error: attempt.reason,
                timestamp: new Date(),
              });
              this.eventBus.emit({
                type: 'model.fallback',
                sessionId: context.sessionId,
                fromProvider: attempt.provider,
                fromModel: attempt.model,
                toProvider: fallbackResult.provider.id,
                toModel: fallbackResult.model.id,
                reason: attempt.reason,
                timestamp: new Date(),
              });
            }
            context.provider = fallbackResult.provider;
            context.model = fallbackResult.model;
            response = fallbackResult.value;
          } else {
            response = await runSingleProvider(
              context.provider,
              context.model.id,
              context.model.supportsStreaming,
            );
          }
        } finally {
          context.safety.endActiveTime();
        }
        const latencyMs = Math.max(0, Date.now() - callStartTime);

        response = {
          ...response,
          content: context.safety.validateOutput(response.content),
        };

        const iterInTokens = response.usage?.inputTokens || 0;
        const iterOutTokens = response.usage?.outputTokens || 0;
        const iterUsage = response.usage || {
          inputTokens: iterInTokens,
          outputTokens: iterOutTokens,
          totalTokens: iterInTokens + iterOutTokens,
        };
        totalInputTokens += iterInTokens;
        totalOutputTokens += iterOutTokens;
        context.safety.recordTokens({
          promptTokens: iterInTokens,
          completionTokens: iterOutTokens,
        });

        const costCalc = calculateModelCost({
          model: context.model.id,
          provider: context.provider.id,
          costTier: context.model.costTier,
          inputTokens: iterInTokens,
          outputTokens: iterOutTokens,
          customPricing: context.pricing,
        });
        if (costCalc.known && costCalc.costUsd !== null) {
          hasKnownCost = true;
          totalCostUsd += costCalc.costUsd;
          context.safety.recordCost(costCalc.costUsd);
        } else {
          hasUnknownCost = true;
        }

        context.persistence?.recordModelUsage({
          sessionId: context.sessionId,
          provider: context.provider.id,
          model: context.model.id,
          tokens: iterUsage,
          costUsd: costCalc.costUsd,
          costKnown: costCalc.known,
          latencyMs,
        });

        this.eventBus.emit({
          type: 'model.request.completed',
          sessionId: context.sessionId,
          provider: context.provider.id,
          model: context.model.id,
          tokens: iterUsage,
          latencyMs,
          costUsd: costCalc.costUsd,
          costKnown: costCalc.known,
          timestamp: new Date(),
        });

        context.messages.push({
          role: 'assistant',
          content: response.content,
          toolCalls: response.toolCalls
        });
        this.checkpointSession(context);

        if (iterInTokens > 0) {
          lastReportedUsage = {
            tokens: iterInTokens + iterOutTokens,
            messageCount: context.messages.length,
          };
          this.eventBus.emit({
            type: 'context.updated',
            sessionId: context.sessionId,
            systemTokens,
            historyTokens: Math.max(0, iterInTokens + iterOutTokens - systemTokens),
            totalTokens: iterInTokens + iterOutTokens,
            maxTokens: maxContextTokens,
            timestamp: new Date(),
          });
        }

        const budgetAfterModel = context.safety.checkSessionCaps();
        if (!budgetAfterModel.allowed) {
          if (response.toolCalls && response.toolCalls.length > 0) {
            for (const tc of response.toolCalls) {
              context.messages.push({
                role: 'tool',
                toolCallId: tc.id,
                content: `Tool execution skipped: ${budgetAfterModel.reason || 'Budget exceeded'}`,
              });
            }
            this.checkpointSession(context);
          }
          this.eventBus.emit({
            type: 'budget.event',
            sessionId: context.sessionId,
            limitName: budgetAfterModel.limitName,
            exceeded: true,
            message: budgetAfterModel.reason || 'Budget exceeded',
            costUsd: totalCostUsd,
            tokensUsed: totalInputTokens + totalOutputTokens,
            timestamp: new Date(),
          });
          throw new BudgetExceededError(
            budgetAfterModel.reason || 'Budget exceeded',
            budgetAfterModel.limitName || 'budget',
            budgetAfterModel.limit ?? 0,
            budgetAfterModel.actual ?? 0,
          );
        }

        if (response.toolCalls && response.toolCalls.length > 0) {
          toolCallsCount += response.toolCalls.length;
          lastAction = context.safety.validateOutput(summarizeToolCallsAction(response.toolCalls));
          const toolResults = await this.executeToolCalls(response.toolCalls, context, runId);
          context.messages.push(...toolResults);
          this.checkpointSession(context);
          if (context.signal.aborted) {
            throw new CancellationError('Agent execution aborted');
          }
        } else {
          // LLM returned final text — done
          const costKnown = !hasUnknownCost && (hasKnownCost || totalInputTokens + totalOutputTokens === 0);
          const finalCostUsd = hasKnownCost ? totalCostUsd : costKnown ? 0 : null;
          const durationMs = Date.now() - startTime;
          const result: AgentResult = {
            agentId: agent.id,
            status: 'completed',
            output: response.content,
            filesChanged: [...context.taskState.filesChanged],
            toolCalls: toolCallsCount,
            steps,
            tokensUsed: {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              totalTokens: totalInputTokens + totalOutputTokens
            },
            costUsd: finalCostUsd,
            costKnown,
            durationMs,
          };

          context.persistence?.finishRun({
            runId,
            sessionId: context.sessionId,
            status: 'completed',
            output: response.content,
            tokensInput: totalInputTokens,
            tokensOutput: totalOutputTokens,
            steps,
            costUsd: finalCostUsd,
            durationMs,
            sessionStatus: 'completed',
          });

          this.eventBus.emit({
            type: 'agent.completed',
            sessionId: context.sessionId,
            agentId: agent.id,
            result,
            timestamp: new Date()
          });

          return result;
        }
      }
    };

    try {
      return await runWithRetryObserver(
        (info) => {
          this.eventBus.emit({
            type: 'retry.attempted',
            sessionId: context.sessionId,
            provider: info.providerId,
            attempt: info.attempt,
            delayMs: info.delayMs,
            reason: context.safety.validateOutput(info.reason),
            timestamp: new Date(),
          });
        },
        executeLoop,
      );
    } catch (error: unknown) {
      const errObj = error instanceof Error ? error : undefined;
      const errMsg = errObj?.message || String(error || 'Unknown error');
      const isCancelled =
        context.signal.aborted ||
        error instanceof CancellationError ||
        errObj?.name === 'CancellationError' ||
        errObj?.name === 'AbortError';
      const isBudget = error instanceof BudgetExceededError || errObj?.name === 'BudgetExceededError';
      const safeError = context.safety.validateOutput(errMsg);
      const status = isCancelled ? 'cancelled' : isBudget ? 'budget_exceeded' : 'failed';
      const budgetExceeded: BudgetExceededDetails | undefined =
        isBudget && error instanceof BudgetExceededError
          ? {
              reason: limitNameToReason(error.limitName),
              limitName: error.limitName,
              used: error.actual,
              limit: error.limit,
            }
          : undefined;
      const costKnown = !hasUnknownCost && (hasKnownCost || totalInputTokens + totalOutputTokens === 0);
      const finalCostUsd = hasKnownCost ? totalCostUsd : costKnown ? 0 : null;
      const durationMs = Date.now() - startTime;

      const result: AgentResult = {
        agentId: agent.id,
        status,
        error: safeError,
        output: '',
        filesChanged: [...context.taskState.filesChanged],
        toolCalls: toolCallsCount,
        steps,
        tokensUsed: {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          totalTokens: totalInputTokens + totalOutputTokens
        },
        costUsd: finalCostUsd,
        costKnown,
        durationMs,
        ...(budgetExceeded ? { budgetExceeded } : {}),
      };

      this.checkpointSession(context);
      context.persistence?.finishRun({
        runId,
        sessionId: context.sessionId,
        status,
        output: safeError,
        tokensInput: totalInputTokens,
        tokensOutput: totalOutputTokens,
        steps,
        costUsd: finalCostUsd,
        durationMs,
        sessionStatus: isCancelled ? 'cancelled' : 'failed',
      });

      this.eventBus.emit({
        type: 'agent.failed',
        sessionId: context.sessionId,
        agentId: agent.id,
        error: safeError,
        timestamp: new Date()
      });

      return result;
    }
  }

  /**
   * Streams a generate request and accumulates the full response.
   */
  private async streamGenerateWithProvider(
    request: GenerateRequest,
    provider: LLMProvider,
    context: AgentContext,
    onChunk: (content: string) => void
  ): Promise<GenerateResponse> {
    let content = '';
    const toolCalls: ToolCall[] = [];
    const toolCallBuffers: Record<string, string> = {};
    const indexToId = new Map<number, string>();
    let inputTokens = 0;
    let outputTokens = 0;
    let finishReason: GenerateResponse['finishReason'] = 'stop';

    const finalizeToolCallBuffers = (): void => {
      for (const tc of toolCalls) {
        const buffer = toolCallBuffers[tc.id];
        if (buffer && Object.keys(tc.arguments).length === 0) {
          try {
            const parsed: unknown = JSON.parse(buffer);
            tc.arguments =
              parsed && typeof parsed === 'object' && !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : {};
          } catch {
            tc.arguments = {};
          }
        }
      }
    };

    let pendingStreamBuffer = '';
    const flushStreamBuffer = (forceAll: boolean): void => {
      if (!pendingStreamBuffer) return;
      if (forceAll) {
        const safe = context.safety.validateOutput(pendingStreamBuffer);
        if (safe) onChunk(safe);
        pendingStreamBuffer = '';
        return;
      }
      const lastSpaceIdx = Math.max(
        pendingStreamBuffer.lastIndexOf(' '),
        pendingStreamBuffer.lastIndexOf('\n'),
        pendingStreamBuffer.lastIndexOf('\t'),
      );
      if (lastSpaceIdx >= 0) {
        const flushable = pendingStreamBuffer.slice(0, lastSpaceIdx + 1);
        pendingStreamBuffer = pendingStreamBuffer.slice(lastSpaceIdx + 1);
        const safe = context.safety.validateOutput(flushable);
        if (safe) onChunk(safe);
      } else if (pendingStreamBuffer.length > 256) {
        const flushable = pendingStreamBuffer.slice(0, pendingStreamBuffer.length - 128);
        pendingStreamBuffer = pendingStreamBuffer.slice(pendingStreamBuffer.length - 128);
        const safe = context.safety.validateOutput(flushable);
        if (safe) onChunk(safe);
      }
    };

    try {
      const stream = provider.stream(request);
      for await (const event of stream) {
        if (context.signal.aborted) {
          throw new CancellationError('Agent execution aborted');
        }

        switch (event.type) {
          case 'content': {
            const delta = event.content || '';
            content += delta;
            pendingStreamBuffer += delta;
            flushStreamBuffer(false);
            this.eventBus.emit({
              type: 'model.stream.delta',
              sessionId: context.sessionId,
              content: context.safety.validateOutput(delta),
              timestamp: new Date()
            });
            break;
          }
          case 'tool_call_start':
            if (event.toolCall?.id && event.toolCall.name) {
              const initialArgs =
                event.toolCall.arguments &&
                typeof event.toolCall.arguments === 'object' &&
                !Array.isArray(event.toolCall.arguments)
                  ? event.toolCall.arguments
                  : {};
              toolCalls.push({
                id: event.toolCall.id,
                name: event.toolCall.name,
                arguments: initialArgs,
              });
              toolCallBuffers[event.toolCall.id] = '';
              const tcIndex = event.toolCall.index ?? toolCalls.length - 1;
              indexToId.set(tcIndex, event.toolCall.id);
            }
            break;
          case 'tool_call_delta': {
            let targetId = event.toolCall?.id;
            if (!targetId && event.toolCall?.index !== undefined) {
              targetId = indexToId.get(event.toolCall.index);
            }
            if (!targetId && event.toolCall?.name) {
              targetId = toolCalls.find((tc) => tc.name === event.toolCall?.name)?.id;
            }
            if (!targetId && toolCalls.length > 0) {
              targetId = toolCalls[toolCalls.length - 1]!.id;
            }
            if (targetId && event.toolCall?.arguments !== undefined) {
              if (typeof event.toolCall.arguments === 'string') {
                toolCallBuffers[targetId] =
                  (toolCallBuffers[targetId] || '') + event.toolCall.arguments;
              } else if (
                typeof event.toolCall.arguments === 'object' &&
                !Array.isArray(event.toolCall.arguments)
              ) {
                const target = toolCalls.find((tc) => tc.id === targetId);
                if (target) {
                  target.arguments = event.toolCall.arguments;
                }
              }
            }
            break;
          }
          case 'tool_call_end':
            finalizeToolCallBuffers();
            break;
          case 'usage':
            inputTokens += event.usage?.inputTokens || 0;
            outputTokens += event.usage?.outputTokens || 0;
            break;
          case 'done':
            finalizeToolCallBuffers();
            finishReason = toolCalls.length > 0 ? 'tool_calls' : 'stop';
            break;
        }
      }
      finalizeToolCallBuffers();
      flushStreamBuffer(true);
      if (context.signal.aborted) {
        throw new CancellationError('Agent execution aborted');
      }
    } catch (err: unknown) {
      if (
        context.signal.aborted ||
        err instanceof CancellationError ||
        (err instanceof Error && (err.name === 'CancellationError' || err.name === 'AbortError'))
      ) {
        throw err instanceof CancellationError ? err : new CancellationError('Agent execution aborted');
      }
      // Only fall back to non-streaming for non-abort stream failures
      return await provider.generate(request);
    }

    return {
      content,
      toolCalls,
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      finishReason,
      model: request.model,
      provider: provider.id
    };
  }

  private getCompletedToolCall(call: ToolCall, context: AgentContext) {
    return (
      context.completedToolCalls?.get(call.id) ??
      (() => {
        const rec = context.persistence?.toolCalls.findById(call.id);
        return rec?.success ? rec : undefined;
      })()
    );
  }

  private async executeSingleToolCall(
    call: ToolCall,
    context: AgentContext,
    agentRunId?: string,
  ): Promise<{ message: Message; finalize: () => void }> {
    const toolName = call.name;
    const toolArgs = call.arguments || {};

    this.eventBus.emit({
      type: 'tool.requested',
      sessionId: context.sessionId,
      toolName,
      toolCallId: call.id,
      timestamp: new Date(),
    });

    try {
      const isSafe = context.safety.validateInput(JSON.stringify(toolArgs));
      if (!isSafe.allowed) {
        return {
          message: {
            role: 'tool',
            toolCallId: call.id,
            content: `Tool execution blocked by safety policy: ${isSafe.reason}`,
          },
          finalize: () => {},
        };
      }

      // Snapshot before first modifying tool call (never touching HEAD/branch)
      if (context.snapshotManager) {
        const snap = await context.snapshotManager.prepareBeforeToolCall(toolName, toolArgs);
        if (snap.created && snap.snapshotId) {
          this.eventBus.emit({
            type: 'checkpoint.created',
            sessionId: context.sessionId,
            checkpointId: snap.snapshotId,
            timestamp: new Date(),
          });
        }
      }

      this.eventBus.emit({
        type: 'tool.started',
        sessionId: context.sessionId,
        toolName,
        toolCallId: call.id,
        timestamp: new Date(),
      });

      const timedPermissions = wrapPermissionsForActiveTimer(context.permissions, context.safety);
      context.safety.beginActiveTime();
      const result = await (async () => {
        try {
          return await this.toolGateway.execute(toolName, toolArgs, {
            sessionId: context.sessionId,
            workspaceDir: context.workspace,
            signal: context.signal,
            permissions: timedPermissions,
            logger: context.logger,
            sandbox: context.sandbox,
            sandboxImage: context.sandboxImage,
            todos: (context.todos ??= []),
            injectionTainted: context.injectionTainted,
            onTodoUpdate: (todos) => {
              context.todos = todos;
              this.eventBus.emit({
                type: 'todo.updated',
                sessionId: context.sessionId,
                todos,
                timestamp: new Date(),
              });
            },
            onInjectionDetected: (info) => {
              context.injectionTainted = true;
              this.eventBus.emit({
                type: 'security.injection_detected',
                sessionId: context.sessionId,
                toolName: info.toolName,
                source: info.source,
                patterns: info.patterns,
                timestamp: new Date(),
              });
            },
            onPolicyDecision: (info) => {
              this.eventBus.emit({
                type: 'policy.decision',
                sessionId: context.sessionId,
                toolName: info.toolName,
                decision: info.decision,
                reason: info.reason,
                timestamp: new Date(),
              });
            },
          });
        } finally {
          context.safety.endActiveTime();
        }
      })();
      if (result.metadata?.injectionDetected || context.permissions.isInjectionTainted?.()) {
        context.injectionTainted = true;
      }

      const safeOutput = result.output ? context.safety.validateOutput(result.output) : '';
      const sanitizedError = result.error ? context.safety.validateOutput(result.error) : undefined;
      let resultContent: string;
      if (result.success) {
        resultContent = safeOutput;
      } else if (safeOutput && sanitizedError) {
        resultContent = `${safeOutput.endsWith('\n') ? safeOutput : `${safeOutput}\n`}[error] ${sanitizedError}`;
      } else {
        resultContent = sanitizedError || safeOutput || 'Tool execution failed.';
      }

      const finalize = () => {
        if (['write_file', 'edit_file', 'create_file'].includes(toolName) && result.success) {
          const argsRecord = toolArgs as Record<string, unknown>;
          const filePath =
            (typeof argsRecord.path === 'string' && argsRecord.path) ||
            (typeof argsRecord.file_path === 'string' && argsRecord.file_path) ||
            undefined;
          if (filePath && !context.taskState.filesChanged.includes(filePath)) {
            context.taskState.filesChanged.push(filePath);
            context.memory.addFileModified(filePath);
          }
        }

        context.persistence?.recordToolCall({
          toolCall: call,
          sessionId: context.sessionId,
          agentRunId,
          output: resultContent,
          success: result.success,
          durationMs: result.durationMs,
        });
        if (result.success) {
          context.completedToolCalls?.set(call.id, {
            id: call.id,
            sessionId: context.sessionId,
            agentRunId,
            toolName,
            input: JSON.stringify(toolArgs),
            output: resultContent,
            success: true,
            durationMs: result.durationMs,
            createdAt: new Date(),
          });
        }

        if (result.success) {
          this.eventBus.emit({
            type: 'tool.completed',
            sessionId: context.sessionId,
            toolName,
            toolCallId: call.id,
            result: { ...result, output: safeOutput, error: sanitizedError },
            timestamp: new Date(),
          });
        } else {
          this.eventBus.emit({
            type: 'tool.failed',
            sessionId: context.sessionId,
            toolName,
            toolCallId: call.id,
            error: sanitizedError || 'Unknown tool error',
            timestamp: new Date(),
          });
        }
      };

      return {
        message: {
          role: 'tool',
          toolCallId: call.id,
          content: resultContent,
        },
        finalize,
      };
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const safeMsg = context.safety.validateOutput(msg);
      return {
        message: {
          role: 'tool',
          toolCallId: call.id,
          content: `Error: ${safeMsg}`,
        },
        finalize: () => {
          context.persistence?.recordToolCall({
            toolCall: call,
            sessionId: context.sessionId,
            agentRunId,
            output: `Error: ${safeMsg}`,
            success: false,
            durationMs: 0,
          });
          this.eventBus.emit({
            type: 'tool.failed',
            sessionId: context.sessionId,
            toolName,
            toolCallId: call.id,
            error: safeMsg,
            timestamp: new Date(),
          });
        },
      };
    }
  }

  private async executeToolCalls(
    toolCalls: ToolCall[],
    context: AgentContext,
    agentRunId?: string,
  ): Promise<Message[]> {
    const results: Message[] = [];

    let idx = 0;
    while (idx < toolCalls.length) {
      const call = toolCalls[idx];
      if (!call) {
        idx += 1;
        continue;
      }
      if (context.signal.aborted) {
        for (let j = idx; j < toolCalls.length; j++) {
          const pending = toolCalls[j];
          if (!pending) continue;
          results.push({
            role: 'tool',
            toolCallId: pending.id,
            content: 'Tool execution aborted by user.',
          });
        }
        return results;
      }

      const canRunInParallel = (tc: ToolCall): boolean =>
        PARALLEL_SAFE_TOOLS.has(tc.name) &&
        this.toolGateway.evaluateDecision(tc.name, tc.arguments || {}, {
          workspaceDir: context.workspace,
          injectionTainted: context.injectionTainted,
          permissions: context.permissions,
        }) !== 'ask';

      // Group contiguous independent read-only calls whose policy decision is not 'ask'
      const batchEnd = canRunInParallel(call)
        ? (() => {
            let end = idx + 1;
            while (end < toolCalls.length) {
              const next = toolCalls[end];
              if (!next || !canRunInParallel(next)) break;
              end += 1;
            }
            return end;
          })()
        : idx + 1;

      const batchTasks: Array<Promise<{ message: Message; finalize: () => void }>> = [];
      for (let b = idx; b < batchEnd; b++) {
        const batchCall = toolCalls[b];
        if (!batchCall) continue;

        const existingDone = this.getCompletedToolCall(batchCall, context);
        if (existingDone) {
          batchTasks.push(
            Promise.resolve({
              message: {
                role: 'tool',
                toolCallId: batchCall.id,
                content: existingDone.output ?? '',
              },
              finalize: () => {},
            }),
          );
          continue;
        }

        const toolBudget = context.safety.checkBeforeToolCall();
        if (!toolBudget.allowed) {
          if (batchTasks.length > 0) {
            const settled = await Promise.all(batchTasks);
            for (const outcome of settled) {
              outcome.finalize();
              results.push(outcome.message);
            }
          }
          for (let j = b; j < toolCalls.length; j++) {
            const pending = toolCalls[j];
            if (!pending) continue;
            results.push({
              role: 'tool',
              toolCallId: pending.id,
              content: `Tool execution skipped: ${toolBudget.reason || 'Budget exceeded'}`,
            });
          }
          context.messages.push(...results);
          this.eventBus.emit({
            type: 'budget.event',
            sessionId: context.sessionId,
            limitName: toolBudget.limitName || 'maxToolCalls',
            exceeded: true,
            message: toolBudget.reason || 'Tool call budget exceeded',
            timestamp: new Date(),
          });
          throw new BudgetExceededError(
            toolBudget.reason || 'Tool call budget exceeded',
            toolBudget.limitName || 'maxToolCalls',
            toolBudget.limit ?? 0,
            toolBudget.actual ?? 0,
          );
        }

        context.safety.recordToolCall();
        batchTasks.push(this.executeSingleToolCall(batchCall, context, agentRunId));
      }

      if (batchTasks.length > 0) {
        const settled = await Promise.all(batchTasks);
        for (const outcome of settled) {
          outcome.finalize();
          results.push(outcome.message);
        }
      }
      idx = batchEnd;
    }

    return results;
  }

  private buildToolDefinitions(): ToolDefinition[] {
    return this.toolGateway.list().map(t => ({
      name: t.name,
      description: t.description,
      parameters: t.jsonSchemaOverride ?? zodSchemaToJsonSchema(t.inputSchema)
    }));
  }
}
