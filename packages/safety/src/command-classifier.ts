import { RiskLevel } from '@yukt/shared';
import { matchCriticalCommand, PolicyEngine, splitCommandSegments } from '@yukt/tools';

export class CommandClassifier {
  private readonly policy = new PolicyEngine();

  classify(
    command: string,
    workspaceDir?: string,
  ): { risk: RiskLevel; reason: string; requiresApproval: boolean } {
    const cmd = command.trim();
    if (!cmd) {
      return { risk: 'medium', reason: 'Empty command', requiresApproval: true };
    }

    const parsed = splitCommandSegments(command);
    for (const seg of parsed.segments) {
      const criticalReason = matchCriticalCommand(seg);
      if (criticalReason) {
        return { risk: 'critical', reason: criticalReason, requiresApproval: true };
      }
    }

    if (
      parsed.unclosedQuote ||
      parsed.hasSubshell ||
      parsed.hasWrapper ||
      parsed.hasRedirection ||
      parsed.hasAmbiguity
    ) {
      return {
        risk: 'high',
        reason: 'Command uses subshells, wrappers, redirection, quotes, or ambiguous shell syntax',
        requiresApproval: true,
      };
    }

    const decision = this.policy.evaluateCommand(command, workspaceDir);
    if (decision === 'block') {
      return { risk: 'critical', reason: 'Blocked critical command', requiresApproval: true };
    }
    if (decision === 'deny') {
      return {
        risk: 'high',
        reason: 'Command targets sensitive file or escapes workspace',
        requiresApproval: true,
      };
    }

    for (const seg of parsed.segments) {
      const trimmedSeg = seg.trim();
      if (/^(?:git\s+push|rm\b|chmod\b|chown\b)/i.test(trimmedSeg)) {
        return {
          risk: 'high',
          reason: 'Modifies system state or external repository significantly',
          requiresApproval: true,
        };
      }
      if (/^(?:npm\s+install|pnpm\s+install|pip\s+install|git\s+commit)/i.test(trimmedSeg)) {
        return {
          risk: 'medium',
          reason: 'Modifies local state or installs dependencies',
          requiresApproval: true,
        };
      }
    }

    if (decision === 'allow') {
      return { risk: 'low', reason: 'Strict read-only operation', requiresApproval: false };
    }

    return { risk: 'medium', reason: 'Requires approval by default policy', requiresApproval: true };
  }
}
