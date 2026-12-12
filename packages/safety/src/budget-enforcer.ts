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

  constructor(private limits: LimitsConfig) {}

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

  /** Resets per-task execution counters (iterations, tool calls, wall clock) for a new prompt while keeping session cost/token totals. */
  resetRun(): void {
    this.usage.toolCalls = 0;
    this.usage.agentIterations = 0;
    this.usage.startTime = Date.now();
  }

  check(): { exceeded: boolean; limitName?: string; limit?: number; actual?: number; message?: string } {
    if (this.limits.maxToolCalls !== undefined && this.usage.toolCalls > this.limits.maxToolCalls) {
      return { exceeded: true, limitName: 'maxToolCalls', limit: this.limits.maxToolCalls, actual: this.usage.toolCalls, message: `Tool call limit exceeded (${this.usage.toolCalls}/${this.limits.maxToolCalls}).` };
    }
    if (this.limits.maxAgentIterations !== undefined && this.usage.agentIterations > this.limits.maxAgentIterations) {
      return { exceeded: true, limitName: 'maxAgentIterations', limit: this.limits.maxAgentIterations, actual: this.usage.agentIterations, message: `Agent iteration limit exceeded (${this.usage.agentIterations}/${this.limits.maxAgentIterations}).` };
    }
    const elapsed = Date.now() - this.usage.startTime;
    if (this.limits.maxTimeMs !== undefined && elapsed > this.limits.maxTimeMs) {
      return { exceeded: true, limitName: 'maxTimeMs', limit: this.limits.maxTimeMs, actual: elapsed, message: `Time limit exceeded (${elapsed}ms/${this.limits.maxTimeMs}ms).` };
    }
    const totalTokens = this.usage.tokens.promptTokens + this.usage.tokens.completionTokens;
    if (this.limits.maxTokens !== undefined && totalTokens > this.limits.maxTokens) {
      return { exceeded: true, limitName: 'maxTokens', limit: this.limits.maxTokens, actual: totalTokens, message: `Token limit exceeded (${totalTokens}/${this.limits.maxTokens}).` };
    }
    if (this.limits.maxCostUsd !== undefined && this.usage.costUsd > this.limits.maxCostUsd) {
      return { exceeded: true, limitName: 'maxCostUsd', limit: this.limits.maxCostUsd, actual: this.usage.costUsd, message: `Cost budget exceeded ($${this.usage.costUsd.toFixed(4)}/$${this.limits.maxCostUsd.toFixed(4)}).` };
    }
    return { exceeded: false };
  }

  getUsage(): typeof this.usage {
    return this.usage;
  }
}
