import { ModelInfo, TokenUsage, Message, ToolCall } from '@yukt/shared';

export type CostTier = 'free' | 'local' | 'low' | 'medium' | 'high';

export interface ModelCapabilities {
  supportsTools: boolean;
  supportsStreaming: boolean;
  supportsVision: boolean;
  supportsReasoning: boolean;
  supportsJsonMode: boolean;
  maxContextWindow: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface GenerateRequest {
  model: string;
  messages: Message[];
  tools?: ToolDefinition[];
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  stop?: string[];
  signal?: AbortSignal;
  responseFormat?: 'text' | 'json';
}

export interface GenerateResponse {
  content: string;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  finishReason: 'stop' | 'tool_calls' | 'length' | 'error' | 'unknown';
  model: string;
  provider: string;
}

export type StreamEventType = 'content' | 'tool_call_start' | 'tool_call_delta' | 'tool_call_end' | 'usage' | 'done' | 'error';

export interface StreamEventToolCall {
  id?: string;
  index?: number;
  name?: string;
  arguments?: Record<string, unknown> | string;
}

export interface StreamEvent {
  type: StreamEventType;
  content?: string;
  toolCall?: StreamEventToolCall;
  usage?: TokenUsage;
  error?: string;
}

export interface LLMProvider {
  id: string;
  name: string;
  
  initialize(): Promise<void>;
  isAvailable(): Promise<boolean>;
  listModels(): Promise<ModelInfo[]>;
  generate(request: GenerateRequest): Promise<GenerateResponse>;
  stream(request: GenerateRequest): AsyncIterable<StreamEvent>;
  getCapabilities(model: string): ModelCapabilities;
}

export interface ProviderHealth {
  provider: string;
  available: boolean;
  latencyMs?: number;
  error?: string;
  models?: number;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    public providerId: string,
    public retryable: boolean = false
  ) {
    super(message);
    this.name = 'ProviderError';
  }
}

export class CancellationError extends Error {
  constructor(message: string = 'Request cancelled') {
    super(message);
    this.name = 'CancellationError';
  }
}
