export interface AgentInfo { id: string; name: string; description: string; }
export type AgentStatus = 'idle' | 'running' | 'completed' | 'failed' | 'cancelled' | 'budget_exceeded';
export type BudgetExceededReason = 'iterations' | 'tool_calls' | 'cost' | 'time' | 'tokens' | 'budget';
export interface BudgetExceededDetails {
  reason: BudgetExceededReason;
  limitName: string;
  used: number;
  limit: number;
}
export interface AgentResult {
  agentId: string;
  status: AgentStatus;
  output: string;
  filesChanged: string[];
  toolCalls: number;
  steps?: number;
  tokensUsed: TokenUsage;
  costUsd?: number | null;
  costKnown?: boolean;
  durationMs: number;
  error?: string;
  budgetExceeded?: BudgetExceededDetails;
  pausedOnIterationLimit?: boolean;
}

export interface TokenUsage { inputTokens: number; outputTokens: number; totalTokens: number; }

export type RiskLevel = 'safe' | 'low' | 'medium' | 'high' | 'critical';
export interface ToolPolicy { riskLevel: RiskLevel; requiresApproval: boolean; filesystemAccess: boolean; networkAccess: boolean; destructive: boolean; timeoutMs: number; maxOutputBytes: number; }
export interface ToolResult { success: boolean; output: string; error?: string; durationMs: number; metadata?: Record<string, unknown>; }

export type CostTier = 'local' | 'free' | 'low' | 'medium' | 'high' | 'unknown';
export interface ModelInfo { id: string; provider: string; name: string; contextWindow?: number; supportsTools: boolean; supportsStreaming: boolean; supportsVision?: boolean; supportsReasoning?: boolean; costTier: CostTier; }

export type SessionStatus = 'active' | 'completed' | 'failed' | 'cancelled' | 'paused';
export interface SessionInfo { id: string; workspace: string; createdAt: Date; updatedAt: Date; model: string; status: SessionStatus; }

export type PermissionAction = 'allow' | 'allow_session' | 'deny' | 'block';
export type ExecutionMode = 'ask' | 'edit' | 'auto';

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';
export interface Message { role: MessageRole; content: string; toolCallId?: string; toolCalls?: ToolCall[]; }
export interface ToolCall { id: string; name: string; arguments: Record<string, unknown>; }
export interface TodoItem { id: string; content: string; status: 'pending' | 'in_progress' | 'completed' | 'cancelled'; }

export type YuktEvent = 
  | { type: 'session.started'; sessionId: string; timestamp: Date }
  | { type: 'session.ended'; sessionId: string; timestamp: Date }
  | { type: 'agent.started'; sessionId: string; agentId: string; agentName: string; timestamp: Date }
  | { type: 'agent.completed'; sessionId: string; agentId: string; result: AgentResult; timestamp: Date }
  | { type: 'agent.failed'; sessionId: string; agentId: string; error: string; timestamp: Date }
  | { type: 'model.request.started'; sessionId: string; provider: string; model: string; timestamp: Date }
  | { type: 'model.request.completed'; sessionId: string; provider: string; model: string; tokens: TokenUsage; latencyMs: number; costUsd?: number | null; costKnown?: boolean; timestamp: Date }
  | { type: 'model.request.failed'; sessionId: string; provider: string; model: string; error: string; timestamp: Date }
  | { type: 'model.fallback'; sessionId: string; fromProvider: string; fromModel: string; toProvider: string; toModel: string; reason: string; timestamp: Date }
  | { type: 'retry.attempted'; sessionId: string; provider: string; attempt: number; delayMs: number; reason: string; timestamp: Date }
  | { type: 'model.stream.delta'; sessionId: string; content: string; timestamp: Date }
  | { type: 'tool.requested'; sessionId: string; toolName: string; toolCallId?: string; timestamp: Date }
  | { type: 'tool.started'; sessionId: string; toolName: string; toolCallId?: string; timestamp: Date }
  | { type: 'tool.completed'; sessionId: string; toolName: string; toolCallId?: string; result: ToolResult; timestamp: Date }
  | { type: 'tool.failed'; sessionId: string; toolName: string; toolCallId?: string; error: string; timestamp: Date }
  | { type: 'policy.decision'; sessionId: string; toolName: string; decision: 'allow' | 'ask' | 'deny' | 'block'; reason?: string; timestamp: Date }
  | {
      type: 'budget.event';
      sessionId: string;
      limitName?: string;
      exceeded: boolean;
      message: string;
      costUsd?: number;
      tokensUsed?: number;
      iterationsUsed?: number;
      iterationsLimit?: number;
      toolCallsUsed?: number;
      toolCallsLimit?: number;
      timestamp: Date;
    }
  | { type: 'security.injection_detected'; sessionId: string; toolName: string; source: string; patterns: string[]; timestamp: Date }
  | { type: 'todo.updated'; sessionId: string; todos: TodoItem[]; timestamp: Date }
  | { type: 'permission.requested'; sessionId: string; toolName: string; action: string; timestamp: Date }
  | { type: 'permission.granted'; sessionId: string; toolName: string; timestamp: Date }
  | { type: 'permission.denied'; sessionId: string; toolName: string; timestamp: Date }
  | { type: 'checkpoint.created'; sessionId: string; checkpointId: string; timestamp: Date }
  | { type: 'checkpoint.restored'; sessionId: string; checkpointId: string; timestamp: Date }
  | {
      type: 'context.updated';
      sessionId: string;
      systemTokens: number;
      historyTokens: number;
      totalTokens: number;
      maxTokens: number;
      compacted?: boolean;
      timestamp: Date;
    };
