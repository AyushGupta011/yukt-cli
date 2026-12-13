import { InputSafetyFilter } from './input-safety.js';
import { OutputSafetyFilter } from './output-safety.js';
import { CommandClassifier } from './command-classifier.js';
import { WorkspaceGuard } from './workspace-guard.js';
import {
  ContentSource,
  InjectionDetectionResult,
  PromptInjectionDetector,
} from './prompt-injection.js';
import { BudgetCheckResult, BudgetEnforcer, LimitsConfig, TokenUsage } from './budget-enforcer.js';

export interface SafetyResult {
  allowed: boolean;
  action: 'allow' | 'ask' | 'deny' | 'block';
  reason?: string;
  warnings: string[];
  limitName?: string;
  limit?: number;
  actual?: number;
}

export class SafetyLayer {
  constructor(
    private inputFilter: InputSafetyFilter,
    private outputFilter: OutputSafetyFilter,
    private commandClassifier: CommandClassifier,
    private workspaceGuard: WorkspaceGuard,
    private promptInjection: PromptInjectionDetector,
    private budgetEnforcer: BudgetEnforcer,
  ) {}
  
  validateInput(input: string): SafetyResult {
    const injectionCheck = this.promptInjection.detect(input, 'user');
    const inputCheck = this.inputFilter.validate(input);
    const warnings = [...inputCheck.warnings, ...(injectionCheck.suspicious ? ['Prompt injection detected'] : [])];
    
    if (injectionCheck.suspicious) {
      return { allowed: false, action: 'block', reason: 'Prompt injection attempt detected', warnings };
    }
    
    return { allowed: inputCheck.safe, action: inputCheck.safe ? 'allow' : 'deny', warnings };
  }
  
  validateOutput(output: string): string {
    return this.outputFilter.filter(output);
  }

  inspectUntrustedContent(text: string, source: ContentSource): InjectionDetectionResult {
    return this.promptInjection.detect(text, source);
  }
  
  validateCommand(command: string, _workspace: string): SafetyResult {
    const wg = this.workspaceGuard.validateCommand(command);
    if (!wg.allowed) {
      return { allowed: false, action: 'block', reason: wg.reason, warnings: [] };
    }
    
    const cc = this.commandClassifier.classify(command);
    if (cc.risk === 'critical') {
      return { allowed: false, action: 'block', reason: cc.reason, warnings: [] };
    }
    
    return { allowed: true, action: cc.requiresApproval ? 'ask' : 'allow', reason: cc.reason, warnings: [] };
  }
  
  validatePath(path: string, _workspace: string): SafetyResult {
    const wg = this.workspaceGuard.validatePath(path);
    if (!wg.allowed) {
      return { allowed: false, action: 'block', reason: wg.reason, warnings: [] };
    }
    return { allowed: true, action: 'allow', warnings: [] };
  }
  
  private toSafetyResult(check: BudgetCheckResult): SafetyResult {
    if (check.exceeded) {
      return {
        allowed: false,
        action: 'block',
        reason: check.message,
        warnings: [],
        limitName: check.limitName,
        limit: check.limit,
        actual: check.actual,
      };
    }
    return { allowed: true, action: 'allow', warnings: [] };
  }

  checkBudget(): SafetyResult {
    return this.toSafetyResult(this.budgetEnforcer.check());
  }

  checkBeforeIteration(): SafetyResult {
    return this.toSafetyResult(this.budgetEnforcer.checkBeforeIteration());
  }

  checkBeforeToolCall(): SafetyResult {
    return this.toSafetyResult(this.budgetEnforcer.checkBeforeToolCall());
  }

  checkSessionCaps(): SafetyResult {
    return this.toSafetyResult(this.budgetEnforcer.checkSessionCaps());
  }

  extendAgentIterations(additionalIterations: number): number {
    return this.budgetEnforcer.extendAgentIterations(additionalIterations);
  }

  getBudgetLimits(): Readonly<LimitsConfig> {
    return this.budgetEnforcer.getLimits();
  }

  enableActiveTimeTracking(): void {
    this.budgetEnforcer.enableActiveTimeTracking();
  }

  beginActiveTime(): void {
    this.budgetEnforcer.beginActiveTime();
  }

  endActiveTime(): void {
    this.budgetEnforcer.endActiveTime();
  }

  pauseActiveTime(): void {
    this.budgetEnforcer.pauseActiveTime();
  }

  resumeActiveTime(): void {
    this.budgetEnforcer.resumeActiveTime();
  }

  getActiveTimeMs(): number {
    return this.budgetEnforcer.getActiveTimeMs();
  }

  recordAgentIteration(): void {
    this.budgetEnforcer.recordAgentIteration();
  }

  recordToolCall(): void {
    this.budgetEnforcer.recordToolCall();
  }

  recordTokens(usage: TokenUsage): void {
    this.budgetEnforcer.recordTokens(usage);
  }

  recordFileChange(path: string): void {
    this.budgetEnforcer.recordFileChange(path);
  }

  recordCost(usd: number): void {
    this.budgetEnforcer.recordCost(usd);
  }

  getBudgetUsage(): ReturnType<BudgetEnforcer['getUsage']> {
    return this.budgetEnforcer.getUsage();
  }

  resetTaskBudget(): void {
    this.budgetEnforcer.resetRun();
  }
}
