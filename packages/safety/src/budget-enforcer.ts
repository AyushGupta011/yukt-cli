export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
}

export interface LimitsConfig {
  maxToolCalls?: number;
  maxAgentIterations?: number;
  maxTimeMs?: number;
  maxTokens?: number;
}

export class BudgetEnforcer {
  private usage = {
    toolCalls: 0,
    agentIterations: 0,
    startTime: Date.now(),
    filesChanged: new Set<string>(),
    networkRequests: 0,
    tokens: { promptTokens: 0, completionTokens: 0 } as TokenUsage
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
  
  check(): { exceeded: boolean; limitName?: string; limit?: number; actual?: number; message?: string } {
    if (this.limits.maxToolCalls && this.usage.toolCalls > this.limits.maxToolCalls) {
      return { exceeded: true, limitName: 'maxToolCalls', limit: this.limits.maxToolCalls, actual: this.usage.toolCalls, message: 'Tool call limit exceeded.' };
    }
    if (this.limits.maxAgentIterations && this.usage.agentIterations > this.limits.maxAgentIterations) {
      return { exceeded: true, limitName: 'maxAgentIterations', limit: this.limits.maxAgentIterations, actual: this.usage.agentIterations, message: 'Agent iteration limit exceeded.' };
    }
    if (this.limits.maxTimeMs && (Date.now() - this.usage.startTime) > this.limits.maxTimeMs) {
      return { exceeded: true, limitName: 'maxTimeMs', limit: this.limits.maxTimeMs, actual: Date.now() - this.usage.startTime, message: 'Time limit exceeded.' };
    }
    const totalTokens = this.usage.tokens.promptTokens + this.usage.tokens.completionTokens;
    if (this.limits.maxTokens && totalTokens > this.limits.maxTokens) {
      return { exceeded: true, limitName: 'maxTokens', limit: this.limits.maxTokens, actual: totalTokens, message: 'Token limit exceeded.' };
    }
    return { exceeded: false };
  }
  
  getUsage(): typeof this.usage {
    return this.usage;
  }
}
