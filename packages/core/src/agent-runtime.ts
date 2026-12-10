import { ToolGateway } from '@yukt/tools';
import { ToolDefinition, GenerateRequest, GenerateResponse } from '@yukt/models';
import { BudgetExceededError, CancellationError, Message, AgentResult, ToolCall } from '@yukt/shared';
import { AgentContext, Agent, EventBus } from './types.js';

/**
 * Converts a Zod schema to a JSON Schema object suitable for LLM function calling.
 * Works by calling .parse({}) to trigger Zod's internal shape, then walking it.
 * Falls back to a generic object schema when introspection is not possible.
 */
function zodSchemaToJsonSchema(schema: any): Record<string, unknown> {
  try {
    const def = schema._def;
    if (!def) return { type: 'object', properties: {} };

    const typeName: string = def.typeName ?? '';

    if (typeName === 'ZodObject') {
      const shape = def.shape?.() ?? {};
      const properties: Record<string, unknown> = {};
      const required: string[] = [];

      for (const [key, fieldSchema] of Object.entries(shape)) {
        const fieldDef = (fieldSchema as any)?._def;
        if (!fieldDef) continue;

        const isOptional = fieldDef.typeName === 'ZodOptional';
        const innerSchema = isOptional ? fieldDef.innerType : fieldSchema;
        properties[key] = zodSchemaToJsonSchema(innerSchema);

        if (!isOptional) {
          required.push(key);
        }
      }

      return { type: 'object', properties, required: required.length > 0 ? required : undefined };
    }

    if (typeName === 'ZodString') {
      const result: any = { type: 'string' };
      if (def.description) result.description = def.description;
      return result;
    }

    if (typeName === 'ZodNumber') return { type: 'number' };
    if (typeName === 'ZodBoolean') return { type: 'boolean' };
    if (typeName === 'ZodArray') {
      return { type: 'array', items: zodSchemaToJsonSchema(def.type) };
    }
    if (typeName === 'ZodEnum') {
      return { type: 'string', enum: def.values };
    }
    if (typeName === 'ZodOptional' || typeName === 'ZodNullable') {
      return zodSchemaToJsonSchema(def.innerType);
    }
    if (typeName === 'ZodDefault') {
      return zodSchemaToJsonSchema(def.innerType);
    }
    if (typeName === 'ZodUnion') {
      return { anyOf: def.options.map((o: any) => zodSchemaToJsonSchema(o)) };
    }

    return { type: 'object', properties: {} };
  } catch {
    return { type: 'object', properties: {} };
  }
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

        const systemPrompt = context.contextBuilder.build();

        const request: GenerateRequest = {
          messages: [
            { role: 'system', content: systemPrompt },
            ...context.messages
          ],
          model: context.model.id,
          tools: toolDefs,
          signal: context.signal
        };

        // Emit model request started
        this.eventBus.emit({
          type: 'model.request.started',
          sessionId: context.sessionId,
          provider: context.provider.id,
          model: context.model.id,
          timestamp: new Date()
        });

        let response;

        // Use streaming if the model supports it, otherwise fall back to generate
        if (context.model.supportsStreaming) {
          response = await this.streamGenerate(request, context, (chunk) => {
            context.onStream(context.safety.validateOutput(chunk));
          });
        } else {
          response = await context.provider.generate(request);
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
    } catch (error: any) {
      const isCancelled =
        context.signal.aborted ||
        error instanceof CancellationError ||
        error?.name === 'CancellationError' ||
        error?.name === 'AbortError';
      const isBudget = error instanceof BudgetExceededError || error?.name === 'BudgetExceededError';
      const safeError = context.safety.validateOutput(error.message || 'Unknown error');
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
  private async streamGenerate(
    request: GenerateRequest,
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
      const stream = context.provider.stream(request);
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
      return await context.provider.generate(request);
    }

    return {
      content,
      toolCalls,
      usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
      finishReason,
      model: request.model,
      provider: context.provider.id
    };
  }

  private async executeToolCalls(toolCalls: any[], context: AgentContext): Promise<Message[]> {
    const results: Message[] = [];

    for (let idx = 0; idx < toolCalls.length; idx++) {
      const call = toolCalls[idx];
      if (context.signal.aborted) {
        for (let j = idx; j < toolCalls.length; j++) {
          results.push({
            role: 'tool',
            toolCallId: toolCalls[j].id,
            content: 'Tool execution aborted by user.',
          });
        }
        return results;
      }

      context.safety.recordToolCall();
      const toolBudget = context.safety.checkBudget();
      if (!toolBudget.allowed) {
        for (let j = idx; j < toolCalls.length; j++) {
          results.push({
            role: 'tool',
            toolCallId: toolCalls[j].id,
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
      const toolArgs = call.arguments || call.args || {};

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
          logger: context.logger as any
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
          const filePath = (toolArgs as any).path || (toolArgs as any).file_path;
          if (filePath && !context.taskState.filesChanged.includes(filePath)) {
            context.taskState.filesChanged.push(filePath);
            context.memory.addFileModified(filePath);
          }
        }

        context.contextBuilder.addToolResult(toolName, resultContent);

        // Emit tool.completed or tool.failed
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

      } catch (error: any) {
        this.eventBus.emit({
          type: 'tool.failed',
          sessionId: context.sessionId,
          toolName,
          error: error.message,
          timestamp: new Date()
        });

        results.push({
          role: 'tool',
          toolCallId: call.id,
          content: `Error: ${error.message}`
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
