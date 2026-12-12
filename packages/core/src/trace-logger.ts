import fs from 'fs';
import path from 'path';
import { getSessionTracePath } from '@yukt/config';
import { SecretDetector } from '@yukt/safety';
import { YuktEvent } from '@yukt/shared';

export interface TraceRecord {
  timestamp: string;
  sessionId: string;
  event: string;
  [key: string]: unknown;
}

function redactUnknown(value: unknown, detector: SecretDetector): unknown {
  if (typeof value === 'string') {
    return detector.redact(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, detector));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (/^(api[_-]?key|token|secret|password|authorization)$/i.test(k) && typeof v === 'string') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactUnknown(v, detector);
      }
    }
    return out;
  }
  return value;
}

export class SessionTraceLogger {
  private tracePath: string;
  private detector = new SecretDetector();

  constructor(sessionId: string, configDir?: string) {
    this.tracePath = getSessionTracePath(sessionId, configDir);
  }

  getTracePath(): string {
    return this.tracePath;
  }

  write(record: TraceRecord): void {
    try {
      fs.mkdirSync(path.dirname(this.tracePath), { recursive: true });
      const sanitized = redactUnknown(record, this.detector);
      const line = `${JSON.stringify(sanitized)}\n`;
      fs.appendFileSync(this.tracePath, line, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Trace write errors should never crash agent execution
    }
  }

  handleEvent(event: YuktEvent): void {
    const ts = event.timestamp instanceof Date ? event.timestamp.toISOString() : new Date().toISOString();

    switch (event.type) {
      case 'model.request.completed':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'llm_call',
          status: 'completed',
          provider: event.provider,
          model: event.model,
          inputTokens: event.tokens.inputTokens,
          outputTokens: event.tokens.outputTokens,
          totalTokens: event.tokens.totalTokens,
          costUsd: event.costUsd ?? null,
          costKnown: event.costKnown ?? false,
          latencyMs: event.latencyMs,
        });
        break;
      case 'model.request.failed':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'llm_call',
          status: 'failed',
          provider: event.provider,
          model: event.model,
          error: event.error,
        });
        break;
      case 'tool.completed':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'tool_call',
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          success: event.result.success,
          durationMs: event.result.durationMs,
          error: event.result.error,
        });
        break;
      case 'tool.failed':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'tool_call',
          toolCallId: event.toolCallId,
          toolName: event.toolName,
          success: false,
          error: event.error,
        });
        break;
      case 'policy.decision':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'policy_decision',
          toolName: event.toolName,
          decision: event.decision,
          reason: event.reason,
        });
        break;
      case 'budget.event':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'budget_event',
          limitName: event.limitName,
          exceeded: event.exceeded,
          message: event.message,
          costUsd: event.costUsd,
          tokensUsed: event.tokensUsed,
        });
        break;
      case 'retry.attempted':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'retry',
          provider: event.provider,
          attempt: event.attempt,
          delayMs: event.delayMs,
          reason: event.reason,
        });
        break;
      case 'model.fallback':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'fallback',
          fromProvider: event.fromProvider,
          fromModel: event.fromModel,
          toProvider: event.toProvider,
          toModel: event.toModel,
          reason: event.reason,
        });
        break;
      case 'security.injection_detected':
        this.write({
          timestamp: ts,
          sessionId: event.sessionId,
          event: 'prompt_injection',
          toolName: event.toolName,
          source: event.source,
          patterns: event.patterns,
        });
        break;
      default:
        break;
    }
  }
}
