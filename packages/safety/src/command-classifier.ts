import { RiskLevel } from '@yukt/shared';

export class CommandClassifier {
  classify(command: string): { risk: RiskLevel; reason: string; requiresApproval: boolean } {
    const cmd = command.trim();
    
    // Critical
    if (cmd.includes('rm -rf /') || cmd.includes('mkfs') || cmd.includes('shutdown')) {
      return { risk: 'critical', reason: 'Destructive system command', requiresApproval: true };
    }
    
    // High
    if (cmd.startsWith('git push') || cmd.startsWith('rm') || cmd.startsWith('chmod')) {
      return { risk: 'high', reason: 'Modifies system state or external repository significantly', requiresApproval: true };
    }
    
    // Medium
    if (cmd.startsWith('npm install') || cmd.startsWith('pip install') || cmd.startsWith('git commit')) {
      return { risk: 'medium', reason: 'Modifies local state or installs dependencies', requiresApproval: true };
    }
    
    // Low
    if (cmd.startsWith('npm ci') || cmd.startsWith('pnpm install --frozen-lockfile')) {
      return { risk: 'low', reason: 'Controlled lockfile installation', requiresApproval: true };
    }
    
    // Safe
    const safePrefixes = ['ls', 'cat', 'git status', 'git diff', 'git log', 'echo', 'pwd'];
    if (safePrefixes.some(p => cmd.startsWith(p))) {
      return { risk: 'low', reason: 'Read-only operation', requiresApproval: false };
    }
    
    return { risk: 'medium', reason: 'Unknown command', requiresApproval: true };
  }
}
