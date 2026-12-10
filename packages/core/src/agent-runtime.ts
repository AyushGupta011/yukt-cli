import { ToolGateway } from '@yukt/tools';
import { ToolDefinition, GenerateRequest, GenerateResponse, LLMProvider } from '@yukt/models';
import { compactMessages, CompactResult, countMessagesTokens, countTokens } from '@yukt/context';
import { BudgetExceededError, CancellationError, Message, AgentResult, ToolCall } from '@yukt/shared';
import { AgentContext, Agent, EventBus } from './types.js';
import { zodSchemaToJsonSchema } from './schema-utils.js';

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

  async runAgent(agent: Agent, context: AgentContext): Promise<AgentResult> {
    const startTime = Date.now();
    this.eventBus.emit({
      type: 'agent.started',
      agentId: agent.id,
      agentName: agent.name,
      sessionId: context.sessionId,
      timestamp: new Date()
    });

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let toolCallsCount = 0;
    let lastReportedUsage: { tokens: number; messageCount: number } | undefined;

    const toolDefs = this.buildToolDefinitions();

    try {
      while (true) {
        if (context.signal.aborted) {
          throw new CancellationError('Agent execution aborted');
        }

        // Record iteration and enforce step/token/time/cost budget
        context.safety.recordAgentIteration();
        const budgetOk = context.safety.checkBudget();
        if (!budgetOk.allowed) {
          throw new BudgetExceededError(
            budgetOk.reason || 'Budget exceeded',
            'budget',
            0,
            0,
          );
        }

        const compacted = await compactAgentContext(context, this.eventBus, false);
        if (compacted.compacted) {
          lastReportedUsage = undefined;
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

        let response: GenerateResponse;
        if (context.modelRouter) {
          const fallbackResult = await context.modelRouter.executeWithFallback(
            {
              taskComplexity: 'moderate',
              requiresTools: true,
              requiresStreaming: context.model.supportsStreaming,
              requiresVision: false,
              preferredProvider: context.provider.id,
              preferredModel: context.model.id,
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

        response = {
          ...response,
          content: context.safety.validateOutput(response.content),
        };

        const iterInTokens = response.usage?.inputTokens || 0;
        const iterOutTokens = response.usage?.outputTokens || 0;
        totalInputTokens += iterInTokens;
        totalOutputTokens += iterOutTokens;
        context.safety.recordTokens({
          promptTokens: iterInTokens,
          completionTokens: iterOutTokens,
        });

        this.eventBus.emit({
          type: 'model.request.completed',
          sessionId: context.sessionId,
          provider: context.provider.id,
          model: context.model.id,
          tokens: response.usage || { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          latencyMs: 0,
          timestamp: new Date()
        });

        context.messages.push({
          role: 'assistant',
          content: response.content,
          toolCalls: response.toolCalls
        });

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

        if (response.toolCalls && response.toolCalls.length > 0) {
          const budgetAfterModel = context.safety.checkBudget();
          if (!budgetAfterModel.allowed) {
            for (const tc of response.toolCalls) {
              context.messages.push({
                role: 'tool',
                toolCallId: tc.id,
                content: `Tool execution skipped: ${budgetAfterModel.reason || 'Budget exceeded'}`,
              });
            }
            throw new BudgetExceededError(
              budgetAfterModel.reason || 'Budget exceeded',
              'maxTokens',
              0,
              0,
            );
          }
          toolCallsCount += response.toolCalls.length;
          const toolResults = await this.executeToolCalls(response.toolCalls, context);
          context.messages.push(...toolResults);
          if (context.signal.aborted) {
            throw new CancellationError('Agent execution aborted');
          }
        } else {
          // LLM returned final text — done
          const result: AgentResult = {
            agentId: agent.id,
            status: 'completed',
            output: response.content,
            filesChanged: [...context.taskState.filesChanged],
            toolCalls: toolCallsCount,
            tokensUsed: {
              inputTokens: totalInputTokens,
              outputTokens: totalOutputTokens,
              totalTokens: totalInputTokens + totalOutputTokens
            },
            durationMs: Date.now() - startTime
          };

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
      const result: AgentResult = {
        agentId: agent.id,
        status: isCancelled ? 'cancelled' : isBudget ? 'budget_exceeded' : 'failed',
        error: safeError,
        output: '',
        filesChanged: [],
        toolCalls: toolCallsCount,
        tokensUsed: {
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          totalTokens: totalInputTokens + totalOutputTokens
        },
        durationMs: Date.now() - startTime
      };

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

  private async executeToolCalls(toolCalls: ToolCall[], context: AgentContext): Promise<Message[]> {
    const results: Message[] = [];

    for (let idx = 0; idx < toolCalls.length; idx++) {
      const call = toolCalls[idx];
      if (!call) continue;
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

      context.safety.recordToolCall();
      const toolBudget = context.safety.checkBudget();
      if (!toolBudget.allowed) {
        for (let j = idx; j < toolCalls.length; j++) {
          const pending = toolCalls[j];
          if (!pending) continue;
          results.push({
            role: 'tool',
            toolCallId: pending.id,
            content: `Tool execution skipped: ${toolBudget.reason || 'Budget exceeded'}`,
          });
        }
        context.messages.push(...results);
        throw new BudgetExceededError(
          toolBudget.reason || 'Tool call budget exceeded',
          'maxToolCalls',
          0,
          0,
        );
      }

      const toolName = call.name;
      const toolArgs = call.arguments || {};

      // Emit tool.requested
      this.eventBus.emit({
        type: 'tool.requested',
        sessionId: context.sessionId,
        toolName,
        timestamp: new Date()
      });

      try {
        const isSafe = context.safety.validateInput(JSON.stringify(toolArgs));
        if (!isSafe.allowed) {
          results.push({
            role: 'tool',
            toolCallId: call.id,
            content: `Tool execution blocked by safety policy: ${isSafe.reason}`
          });
          continue;
        }

        // Emit tool.started
        this.eventBus.emit({
          type: 'tool.started',
          sessionId: context.sessionId,
          toolName,
          timestamp: new Date()
        });

        const result = await this.toolGateway.execute(toolName, toolArgs, {
          sessionId: context.sessionId,
          workspaceDir: context.workspace,
          signal: context.signal,
          permissions: context.permissions,
          logger: context.logger as unknown as import('@yukt/tools').ToolContext['logger'],
        });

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

        // Track file changes in task state
        if (['write_file', 'edit_file', 'create_file'].includes(toolName)) {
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

        // Single source of truth for conversation messages: do NOT duplicate tool results in system prompt
        if (result.success) {
          this.eventBus.emit({
            type: 'tool.completed',
            sessionId: context.sessionId,
            toolName,
            result: { ...result, output: safeOutput, error: sanitizedError },
            timestamp: new Date()
          });
        } else {
          this.eventBus.emit({
            type: 'tool.failed',
            sessionId: context.sessionId,
            toolName,
            error: sanitizedError || 'Unknown tool error',
            timestamp: new Date()
          });
        }

        results.push({
          role: 'tool',
          toolCallId: call.id,
          content: resultContent
        });

      } catch (error: unknown) {
        const msg = error instanceof Error ? error.message : String(error);
        this.eventBus.emit({
          type: 'tool.failed',
          sessionId: context.sessionId,
          toolName,
          error: msg,
          timestamp: new Date()
        });

        results.push({
          role: 'tool',
          toolCallId: call.id,
          content: `Error: ${msg}`
        });
      }
    }

    return results;
  }

  private buildToolDefinitions(): ToolDefinition[] {
    return this.toolGateway.list().map(t => ({
      name: t.name,
      description: t.description,
      parameters: zodSchemaToJsonSchema(t.inputSchema)
    }));
  }
}
