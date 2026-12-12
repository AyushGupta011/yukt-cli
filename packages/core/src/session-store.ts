import { randomUUID } from 'crypto';
import { Message, SecretDetector, SessionStatus, TodoItem, ToolCall, TokenUsage } from '@yukt/shared';
import {
  AgentRunRepository,
  CheckpointRecord,
  CheckpointRepository,
  Database,
  MessageRepository,
  SessionRecord,
  SessionRepository,
  ToolCallRecord,
  ToolCallRepository,
  UsageRepository,
} from '@yukt/storage';

export interface RestoredSessionState {
  session: SessionRecord;
  messages: Array<Message & { id: string }>;
  completedToolCalls: Map<string, ToolCallRecord>;
  checkpoints: CheckpointRecord[];
  summary?: string;
  initialSnapshotRef?: string;
  todos?: TodoItem[];
}

export class SessionPersistence {
  readonly sessions: SessionRepository;
  readonly messages: MessageRepository;
  readonly toolCalls: ToolCallRepository;
  readonly usage: UsageRepository;
  readonly checkpoints: CheckpointRepository;
  readonly agentRuns: AgentRunRepository;
  private readonly secretDetector = new SecretDetector();

  constructor(db: Database) {
    this.sessions = new SessionRepository(db);
    this.messages = new MessageRepository(db);
    this.toolCalls = new ToolCallRepository(db);
    this.usage = new UsageRepository(db);
    this.checkpoints = new CheckpointRepository(db);
    this.agentRuns = new AgentRunRepository(db);
  }

  ensureSession(params: {
    sessionId: string;
    workspace: string;
    model: string;
    status?: SessionStatus;
    metadata?: Record<string, unknown>;
  }): SessionRecord {
    const existing = this.sessions.findById(params.sessionId);
    if (existing) return existing;
    return this.sessions.create({
      id: params.sessionId,
      workspace: params.workspace,
      model: params.model,
      status: params.status ?? 'active',
      metadata: params.metadata,
    });
  }

  loadSession(sessionId: string): RestoredSessionState | undefined {
    const session = this.sessions.findById(sessionId);
    if (!session) return undefined;

    const messages = this.messages.findBySessionId(sessionId);
    const toolCallList = this.toolCalls.findBySessionId(sessionId);
    const completedToolCalls = new Map<string, ToolCallRecord>();
    for (const tc of toolCallList) {
      if (tc.success) {
        completedToolCalls.set(tc.id, tc);
      }
    }
    const checkpoints = this.checkpoints.findBySessionId(sessionId);
    const summary =
      typeof session.metadata?.summary === 'string' ? session.metadata.summary : undefined;
    const initialSnapshotRef =
      typeof session.metadata?.initialSnapshotRef === 'string'
        ? session.metadata.initialSnapshotRef
        : undefined;
    const todos = Array.isArray(session.metadata?.todos)
      ? (session.metadata.todos as TodoItem[])
      : undefined;

    return {
      session,
      messages,
      completedToolCalls,
      checkpoints,
      summary,
      initialSnapshotRef,
      todos,
    };
  }

  findLatestSession(): SessionRecord | undefined {
    return this.sessions.findRecent(1)[0];
  }

  private sanitizeMessage(msg: Message): Message & { id: string } {
    const withId = msg as Message & { id?: string };
    const safeContent = msg.content ? this.secretDetector.redact(msg.content) : msg.content;
    const safeToolCalls = msg.toolCalls?.map((tc) => ({
      ...tc,
      arguments: JSON.parse(this.secretDetector.redact(JSON.stringify(tc.arguments ?? {}))) as Record<
        string,
        unknown
      >,
    }));
    return {
      ...msg,
      id: withId.id || randomUUID(),
      content: safeContent,
      ...(safeToolCalls ? { toolCalls: safeToolCalls } : {}),
    };
  }

  checkpointMessages(
    sessionId: string,
    messages: Message[],
    metadataUpdates?: Record<string, unknown>,
  ): void {
    const existingSession = this.sessions.findById(sessionId);
    const normalized: Array<Message & { id: string }> = messages.map((msg) =>
      this.sanitizeMessage(msg),
    );

    this.messages.replaceSessionMessages(sessionId, normalized);
    if (existingSession) {
      const mergedMeta = metadataUpdates
        ? { ...(existingSession.metadata ?? {}), ...metadataUpdates }
        : existingSession.metadata;
      this.sessions.update(sessionId, {
        ...(metadataUpdates ? { metadata: mergedMeta } : {}),
      });
    }
  }

  recordToolCall(params: {
    toolCall: ToolCall;
    sessionId: string;
    agentRunId?: string;
    output: string;
    success: boolean;
    durationMs: number;
  }): void {
    this.toolCalls.create({
      id: params.toolCall.id || randomUUID(),
      sessionId: params.sessionId,
      agentRunId: params.agentRunId,
      toolName: params.toolCall.name,
      input: this.secretDetector.redact(JSON.stringify(params.toolCall.arguments ?? {})),
      output: this.secretDetector.redact(params.output),
      success: params.success,
      durationMs: params.durationMs,
    });
  }

  recordModelUsage(params: {
    sessionId: string;
    provider: string;
    model: string;
    tokens: TokenUsage;
    costUsd: number | null;
    costKnown: boolean;
    latencyMs: number;
  }): void {
    this.usage.create({
      id: randomUUID(),
      sessionId: params.sessionId,
      provider: params.provider,
      model: params.model,
      inputTokens: params.tokens.inputTokens,
      outputTokens: params.tokens.outputTokens,
      costUsd: params.costUsd,
      costKnown: params.costKnown,
      latencyMs: params.latencyMs,
    });
  }

  startRun(params: {
    runId: string;
    sessionId: string;
    agentId: string;
    agentName: string;
    input: string;
  }): void {
    this.agentRuns.create({
      id: params.runId,
      sessionId: params.sessionId,
      agentId: params.agentId,
      agentName: params.agentName,
      status: 'running',
      input: this.secretDetector.redact(params.input),
    });
  }

  finishRun(params: {
    runId: string;
    sessionId: string;
    status: string;
    output?: string;
    tokensInput?: number;
    tokensOutput?: number;
    steps?: number;
    costUsd?: number | null;
    durationMs: number;
    sessionStatus: SessionStatus;
  }): void {
    this.agentRuns.update(params.runId, {
      status: params.status,
      output: params.output !== undefined ? this.secretDetector.redact(params.output) : undefined,
      tokensInput: params.tokensInput,
      tokensOutput: params.tokensOutput,
      steps: params.steps,
      costUsd: params.costUsd,
      durationMs: params.durationMs,
    });
    this.sessions.update(params.sessionId, {
      status: params.sessionStatus,
    });
  }
}
