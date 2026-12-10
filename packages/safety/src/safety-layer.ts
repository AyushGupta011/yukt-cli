import { InputSafetyFilter } from './input-safety.js';
import { OutputSafetyFilter } from './output-safety.js';
import { CommandClassifier } from './command-classifier.js';
import { WorkspaceGuard } from './workspace-guard.js';
import { PromptInjectionDetector } from './prompt-injection.js';
import { BudgetEnforcer } from './budget-enforcer.js';

export interface SafetyResult {
  allowed: boolean;
  action: 'allow' | 'ask' | 'deny' | 'block';
  reason?: string;
  warnings: string[];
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
  
  checkBudget(): SafetyResult {
    const check = this.budgetEnforcer.check();
    if (check.exceeded) {
      return { allowed: false, action: 'block', reason: check.message, warnings: [] };
    }
    return { allowed: true, action: 'allow', warnings: [] };
  }
}
