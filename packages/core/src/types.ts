// The requested types for @yukt/core
import { Message, AgentResult, ExecutionMode, YuktEvent, ModelInfo } from '@yukt/shared';
import { LLMProvider, ModelRouter } from '@yukt/models';
import { ToolGateway, PermissionManager } from '@yukt/tools';
import { SafetyLayer } from '@yukt/safety';
import { ContextMemory, ContextBuilder } from '@yukt/context';
import { LimitsConfig } from '@yukt/config';

export interface ContextCompactionConfig {
  maxTokens?: number;
  compactThresholdRatio?: number;
  keepRecentMessages?: number;
  summaryModel?: string;
}

export interface AgentContext {
  sessionId: string;
  userRequest: string;
  taskState: TaskState;
  workspace: string;
  toolGateway: ToolGateway;
  provider: LLMProvider;
  model: ModelInfo;
  modelRouter?: ModelRouter;
  fallbackModels?: string[];
  fallbackProviders?: string[];
  summaryProvider?: LLMProvider;
  contextConfig?: ContextCompactionConfig;
  safety: SafetyLayer;
  memory: ContextMemory;
  contextBuilder: ContextBuilder;
  mode: ExecutionMode;
  signal: AbortSignal;
  limits: LimitsConfig;
  messages: Message[];
  permissions: PermissionManager;
  logger: Console;
  onEvent: (event: YuktEvent) => void;
  onStream: (content: string) => void;
}

export interface TaskState {
  status: 'pending' | 'planning' | 'coding' | 'testing' | 'debugging' | 'reviewing' | 'completed' | 'failed';
  plan?: string;
  filesChanged: string[];
  testResults?: TestResult;
  debugAttempts: number;
  reviewResult?: ReviewResult;
}

export interface TestResult {
  passed: boolean;
  output: string;
  exitCode: number;
  testsPassed?: number;
  testsFailed?: number;
}

export interface ReviewResult {
  approved: boolean;
  comments: string[];
  issues: string[];
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  execute(context: AgentContext): Promise<AgentResult>;
}

// Ensure an event bus interface is available since we reference it in AgentRuntime
export interface EventBus {
  emit(event: YuktEvent): void;
}
