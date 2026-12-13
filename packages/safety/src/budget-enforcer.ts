export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface LimitsConfig {
  maxToolCalls?: number;
  maxAgentIterations?: number;
  maxTimeMs?: number;
  maxTokens?: number;
  maxCostUsd?: number;
}

export interface BudgetCheckResult {
  exceeded: boolean;
  limitName?: string;
  limit?: number;
  actual?: number;
  message?: string;
}

export class BudgetEnforcer {
  private usage = {
    toolCalls: 0,
    agentIterations: 0,
    startTime: Date.now(),
    filesChanged: new Set<string>(),
    networkRequests: 0,
    tokens: { promptTokens: 0, completionTokens: 0 } as TokenUsage,
    costUsd: 0,
  };
  private limits: LimitsConfig;

  constructor(limits: LimitsConfig) {
    this.limits = { ...limits };
  }

  recordToolCall(): void { this.usage.toolCalls++; }
  recordAgentIteration(): void { this.usage.agentIterations++; }
  recordFileChange(path: string): void { this.usage.filesChanged.add(path); }
  recordNetworkRequest(): void { this.usage.networkRequests++; }
  recordTokens(usage: TokenUsage): void {
    this.usage.tokens.promptTokens += usage.promptTokens;
    this.usage.tokens.completionTokens += usage.completionTokens;
  }
  recordCost(usd: number): void {
    if (Number.isFinite(usd) && usd > 0) {
      this.usage.costUsd += usd;
    }
  }

  /** Resets per-task loop counters (iterations, tool calls) for a new prompt while keeping session cost, token, and wall-time caps cumulative. */
  resetRun(): void {
    this.usage.toolCalls = 0;
    this.usage.agentIterations = 0;
  }

  /**
   * Extends ONLY the per-run agent iteration limit (used when the interactive user approves +N iterations).
   * Cost and wall-time caps remain session-level and are never modified here.
   */
  extendAgentIterations(additionalIterations: number): number {
    const extra = Math.floor(additionalIterations);
    if (!Number.isFinite(extra) || extra <= 0) {
      return this.limits.maxAgentIterations ?? 0;
    }
    const base = this.limits.maxAgentIterations ?? this.usage.agentIterations;
    this.limits.maxAgentIterations = base + extra;
    return this.limits.maxAgentIterations;
  }

  getLimits(): Readonly<LimitsConfig> {
    return { ...this.limits };
  }

  /** Checks session-level resource caps (wall time, cumulative tokens, cumulative USD cost). */
  checkSessionCaps(): BudgetCheckResult {
    const elapsed = Date.now() - this.usage.startTime;
    if (this.limits.maxTimeMs !== undefined && elapsed > this.limits.maxTimeMs) {
      return {
        exceeded: true,
        limitName: 'maxTimeMs',
        limit: this.limits.maxTimeMs,
        actual: elapsed,
        message: `Time limit exceeded (${elapsed}ms/${this.limits.maxTimeMs}ms).`,
      };
    }
    const totalTokens = this.usage.tokens.promptTokens + this.usage.tokens.completionTokens;
    if (this.limits.maxTokens !== undefined && totalTokens > this.limits.maxTokens) {
      return {
        exceeded: true,
        limitName: 'maxTokens',
        limit: this.limits.maxTokens,
        actual: totalTokens,
        message: `Token limit exceeded (${totalTokens}/${this.limits.maxTokens} tokens).`,
      };
    }
    if (this.limits.maxCostUsd !== undefined && this.usage.costUsd > this.limits.maxCostUsd) {
      return {
        exceeded: true,
        limitName: 'maxCostUsd',
        limit: this.limits.maxCostUsd,
        actual: this.usage.costUsd,
        message: `Cost budget exceeded ($${this.usage.costUsd.toFixed(4)}/$${this.limits.maxCostUsd.toFixed(4)}).`,
      };
    }
    return { exceeded: false };
  }

  /** Pre-iteration guard: stops BEFORE starting a new iteration when agentIterations >= maxAgentIterations or a session cap is exceeded. */
  checkBeforeIteration(): BudgetCheckResult {
    if (
      this.limits.maxAgentIterations !== undefined &&
      this.usage.agentIterations >= this.limits.maxAgentIterations
    ) {
      return {
        exceeded: true,
        limitName: 'maxAgentIterations',
        limit: this.limits.maxAgentIterations,
        actual: this.usage.agentIterations,
        message: `Agent iteration limit exceeded (${this.usage.agentIterations}/${this.limits.maxAgentIterations} iterations).`,
      };
    }
    return this.checkSessionCaps();
  }

  /** Pre-tool-call guard: stops BEFORE dispatching a tool call when toolCalls >= maxToolCalls or a session cap is exceeded. */
  checkBeforeToolCall(): BudgetCheckResult {
    if (this.limits.maxToolCalls !== undefined && this.usage.toolCalls >= this.limits.maxToolCalls) {
      return {
        exceeded: true,
        limitName: 'maxToolCalls',
        limit: this.limits.maxToolCalls,
        actual: this.usage.toolCalls,
        message: `Tool call limit exceeded (${this.usage.toolCalls}/${this.limits.maxToolCalls} tool calls).`,
      };
    }
    return this.checkSessionCaps();
  }

  check(): BudgetCheckResult {
    if (this.limits.maxToolCalls !== undefined && this.usage.toolCalls > this.limits.maxToolCalls) {
      return { exceeded: true, limitName: 'maxToolCalls', limit: this.limits.maxToolCalls, actual: this.usage.toolCalls, message: `Tool call limit exceeded (${this.usage.toolCalls}/${this.limits.maxToolCalls} tool calls).` };
    }
    if (this.limits.maxAgentIterations !== undefined && this.usage.agentIterations > this.limits.maxAgentIterations) {
      return { exceeded: true, limitName: 'maxAgentIterations', limit: this.limits.maxAgentIterations, actual: this.usage.agentIterations, message: `Agent iteration limit exceeded (${this.usage.agentIterations}/${this.limits.maxAgentIterations} iterations).` };
    }
    return this.checkSessionCaps();
  }

  getUsage(): typeof this.usage {
    return this.usage;
  }
}
