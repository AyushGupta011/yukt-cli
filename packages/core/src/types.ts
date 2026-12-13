// The requested types for @yukt/core
import { Message, AgentResult, ExecutionMode, YuktEvent, ModelInfo, TodoItem, YuktLogger } from '@yukt/shared';
import { LLMProvider, ModelRouter } from '@yukt/models';
import { ToolGateway, PermissionManager } from '@yukt/tools';
import { SafetyLayer } from '@yukt/safety';
import { ContextMemory, ContextBuilder } from '@yukt/context';
import { LimitsConfig, ModelPricingEntry } from '@yukt/config';
import { ToolCallRecord } from '@yukt/storage';
import type { SessionPersistence } from './session-store.js';
import type { WorkspaceSnapshotManager } from './snapshot-manager.js';
import type { SessionTraceLogger } from './trace-logger.js';

export interface ContextCompactionConfig {
  maxTokens?: number;
  compactThresholdRatio?: number;
  keepRecentMessages?: number;
  summaryModel?: string;
}

export type AgentLogger = YuktLogger;

export interface IterationLimitPromptInfo {
  used: number;
  limit: number;
  defaultExtension: number;
  filesChanged: string[];
  todos: TodoItem[];
  lastAction: string;
  summaryText: string;
}

export type IterationLimitDecision =
  | boolean
  | {
      continue: boolean;
      additionalIterations?: number;
    };

export interface AgentContext {
  sessionId: string;
  agentRunId?: string;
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
  pricing?: Record<string, ModelPricingEntry>;
  persistence?: SessionPersistence;
  snapshotManager?: WorkspaceSnapshotManager;
  traceLogger?: SessionTraceLogger;
  completedToolCalls?: Map<string, ToolCallRecord>;
  safety: SafetyLayer;
  memory: ContextMemory;
  contextBuilder: ContextBuilder;
  mode: ExecutionMode;
  signal: AbortSignal;
  limits: LimitsConfig;
  sandbox?: boolean;
  sandboxImage?: string;
  todos?: TodoItem[];
  injectionTainted?: boolean;
  messages: Message[];
  permissions: PermissionManager;
  logger: AgentLogger;
  onEvent: (event: YuktEvent) => void;
  onStream: (content: string) => void;
  onIterationLimitReached?: (info: IterationLimitPromptInfo) => Promise<IterationLimitDecision>;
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
