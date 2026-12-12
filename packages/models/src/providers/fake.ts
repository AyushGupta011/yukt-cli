import { CostTier, ModelInfo, TokenUsage, ToolCall } from '@yukt/shared';
import {
  CancellationError,
  GenerateRequest,
  GenerateResponse,
  LLMProvider,
  ModelCapabilities,
  ProviderError,
  StreamEvent,
} from '../types.js';

export interface FakeResponse {
  content?: string;
  toolCalls?: ToolCall[];
  usage?: TokenUsage;
  /** Split streamed content and tool-call JSON into chunks of this length (default: 16). */
  chunkSize?: number;
  /** Optional artificial delay per streamed chunk in milliseconds (default: 0). */
  delayMs?: number;
}

export type FakeFailureKind = '429' | '500' | 'timeout' | 'abort' | 'error';

export interface FakeFailure {
  kind: FakeFailureKind;
  message?: string;
}

export interface FakeModelOptions {
  id?: string;
  name?: string;
  modelId?: string;
  costTier?: CostTier;
  responses?: FakeResponse[];
  /** 1-based call index -> scripted failure to inject on that call. */
  failures?: Record<number, FakeFailure>;
  defaultUsage?: TokenUsage;
  capabilities?: Partial<ModelCapabilities>;
  /** When true, tool_call_delta events omit `name` (mimicking OpenAI SSE). Default: false. */
  omitDeltaName?: boolean;
  /** When true, tool_call_delta events omit `id` (testing index-based correlation). Default: false. */
  omitDeltaId?: boolean;
}

const DEFAULT_USAGE: TokenUsage = {
  inputTokens: 10,
  outputTokens: 10,
  totalTokens: 20,
};

function chunkString(text: string, size: number): string[] {
  if (!text) return [];
  const chunkLen = Math.max(1, size);
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += chunkLen) {
    chunks.push(text.slice(i, i + chunkLen));
  }
  return chunks;
}

export class FakeModel implements LLMProvider {
  id: string;
  name: string;
  private modelId: string;
  private costTier: CostTier;
  private responses: FakeResponse[];
  private failures: Map<number, FakeFailure>;
  private defaultUsage: TokenUsage;
  private capabilities: ModelCapabilities;
  private omitDeltaName: boolean;
  private omitDeltaId: boolean;
  private callCount = 0;
  private responseCursor = 0;

  public readonly recordedRequests: GenerateRequest[] = [];

  constructor(options: FakeModelOptions = {}) {
    this.id = options.id ?? 'fake';
    this.name = options.name ?? 'Fake Model';
    this.modelId = options.modelId ?? 'fake-model';
    this.costTier = options.costTier ?? 'free';
    this.responses = options.responses ?? [];
    this.failures = new Map(
      Object.entries(options.failures ?? {}).map(([k, v]) => [Number(k), v]),
    );
    this.defaultUsage = options.defaultUsage ?? DEFAULT_USAGE;
    this.omitDeltaName = options.omitDeltaName ?? false;
    this.omitDeltaId = options.omitDeltaId ?? false;
    this.capabilities = {
      supportsTools: true,
      supportsStreaming: true,
      supportsVision: false,
      supportsReasoning: false,
      supportsJsonMode: true,
      maxContextWindow: 128000,
      ...options.capabilities,
    };
  }

  async initialize(): Promise<void> {}

  async isAvailable(): Promise<boolean> {
    return true;
  }

  getModelInfo(): ModelInfo {
    return {
      id: this.modelId,
      name: this.modelId,
      provider: this.id,
      contextWindow: this.capabilities.maxContextWindow,
      supportsTools: this.capabilities.supportsTools,
      supportsStreaming: this.capabilities.supportsStreaming,
      supportsVision: this.capabilities.supportsVision,
      supportsReasoning: this.capabilities.supportsReasoning,
      costTier: this.costTier,
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    return [this.getModelInfo()];
  }

  getCapabilities(_model: string): ModelCapabilities {
    return { ...this.capabilities };
  }

  getCallCount(): number {
    return this.callCount;
  }

  reset(): void {
    this.callCount = 0;
    this.responseCursor = 0;
    this.recordedRequests.length = 0;
  }

  private recordRequest(request: GenerateRequest): void {
    this.recordedRequests.push({
      ...request,
      messages: request.messages.map((m) => ({
        ...m,
        toolCalls: m.toolCalls ? m.toolCalls.map((tc) => ({ ...tc })) : undefined,
      })),
      tools: request.tools ? request.tools.map((t) => ({ ...t })) : undefined,
    });
  }

  private throwIfAborted(signal?: AbortSignal): void {
    if (signal?.aborted) {
      throw new CancellationError('FakeModel request aborted');
    }
  }

  private throwIfFailureInjected(callNumber: number): void {
    const failure = this.failures.get(callNumber);
    if (!failure) return;

    switch (failure.kind) {
      case '429':
        throw new ProviderError(failure.message ?? 'HTTP 429: Rate limit exceeded', this.id, true);
      case '500':
        throw new ProviderError(failure.message ?? 'HTTP 500: Internal server error', this.id, true);
      case 'timeout':
        throw new ProviderError(failure.message ?? 'Request timed out', this.id, true);
      case 'abort':
        throw new CancellationError(failure.message ?? 'Request aborted by failure injection');
      case 'error':
        throw new ProviderError(failure.message ?? 'FakeModel scripted error', this.id, false);
    }
  }

  private nextResponse(): FakeResponse {
    if (this.responses.length === 0) {
      return { content: 'FakeModel default response' };
    }
    const idx = Math.min(this.responseCursor, this.responses.length - 1);
    this.responseCursor++;
    return this.responses[idx] ?? { content: '' };
  }

  async generate(request: GenerateRequest): Promise<GenerateResponse> {
    this.throwIfAborted(request.signal);
    this.recordRequest(request);
    this.callCount++;
    this.throwIfFailureInjected(this.callCount);

    const template = this.nextResponse();
    const toolCalls = (template.toolCalls ?? []).map((tc) => ({ ...tc }));
    const usage = template.usage ?? { ...this.defaultUsage };

    return {
      content: template.content ?? '',
      toolCalls,
      usage,
      finishReason: toolCalls.length > 0 ? 'tool_calls' : 'stop',
      model: request.model,
      provider: this.id,
    };
  }

  async *stream(request: GenerateRequest): AsyncIterable<StreamEvent> {
    this.throwIfAborted(request.signal);
    this.recordRequest(request);
    this.callCount++;
    this.throwIfFailureInjected(this.callCount);

    const template = this.nextResponse();
    const chunkSize = template.chunkSize ?? 16;
    const delayMs = template.delayMs ?? 0;

    if (template.content) {
      for (const chunk of chunkString(template.content, chunkSize)) {
        this.throwIfAborted(request.signal);
        yield { type: 'content', content: chunk };
        if (delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    if (template.toolCalls) {
      for (let i = 0; i < template.toolCalls.length; i++) {
        this.throwIfAborted(request.signal);
        const tc = template.toolCalls[i];
        if (!tc) continue;

        yield {
          type: 'tool_call_start',
          toolCall: {
            id: tc.id,
            index: i,
            name: tc.name,
            arguments: {},
          },
        };

        const argsJson = JSON.stringify(tc.arguments ?? {});
        for (const chunk of chunkString(argsJson, chunkSize)) {
          this.throwIfAborted(request.signal);
          yield {
            type: 'tool_call_delta',
            toolCall: {
              id: this.omitDeltaId ? undefined : tc.id,
              index: i,
              name: this.omitDeltaName ? undefined : tc.name,
              arguments: chunk,
            },
          };
          if (delayMs > 0) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
          }
        }

        yield {
          type: 'tool_call_end',
          toolCall: {
            id: tc.id,
            index: i,
            name: tc.name,
          },
        };
      }
    }

    const usage = template.usage ?? { ...this.defaultUsage };
    yield { type: 'usage', usage };
    yield { type: 'done' };
  }
}
