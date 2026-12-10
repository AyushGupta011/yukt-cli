import { Tool } from './types.js';

export type PolicyDecision = 'allow' | 'ask' | 'deny' | 'block';

export interface PolicyRule {
  pattern: string | RegExp;
  decision: PolicyDecision;
  reason: string;
}

export class PolicyEngine {
  private rules: PolicyRule[] = [];
  
  addRule(rule: PolicyRule): void {
    this.rules.push(rule);
  }
  
  evaluate(tool: Tool, _input: unknown): PolicyDecision {
    if (tool.policy.riskLevel === 'critical') return 'block';
    if (tool.policy.riskLevel === 'high') return 'ask';
    return tool.policy.requiresApproval ? 'ask' : 'allow';
  }
  
  evaluateCommand(command: string): PolicyDecision {
    const safeCommands = ['ls', 'dir', 'cat', 'git status', 'git diff', 'git log', 'pwd', 'whoami', 'echo', 'which'];
    const askCommands = ['npm install', 'pnpm install', 'git commit', 'git push', 'pip install', 'cargo install', 'go get'];
    const blockCommands = ['rm -rf /', 'format', 'shutdown', 'reboot', 'mkfs', 'dd'];

    const cmdBase = command.trim();
    for (const block of blockCommands) {
      if (cmdBase.includes(block)) return 'block';
    }

    for (const safe of safeCommands) {
      if (cmdBase.startsWith(safe)) return 'allow';
    }

    for (const ask of askCommands) {
      if (cmdBase.startsWith(ask)) return 'ask';
    }

    return 'ask'; 
  }
}
