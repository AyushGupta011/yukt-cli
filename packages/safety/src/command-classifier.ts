import { RiskLevel } from '@yukt/shared';
import { matchCriticalCommand, splitCommandSegments } from '@yukt/tools';

export class CommandClassifier {
  classify(command: string): { risk: RiskLevel; reason: string; requiresApproval: boolean } {
    const cmd = command.trim();
    if (!cmd) {
      return { risk: 'medium', reason: 'Empty command', requiresApproval: true };
    }

    const parsed = splitCommandSegments(cmd);
    for (const seg of parsed.segments) {
      const criticalReason = matchCriticalCommand(seg);
      if (criticalReason) {
        return { risk: 'critical', reason: criticalReason, requiresApproval: true };
      }
    }

    if (parsed.unclosedQuote || parsed.hasSubshell || parsed.hasWrapper || parsed.hasRedirection) {
      return {
        risk: 'high',
        reason: 'Command uses subshells, wrappers, redirection, or unclosed quotes',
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

    const safePrefixes = ['ls', 'dir', 'cat', 'type', 'git status', 'git diff', 'git log', 'pwd'];
    const allSafe = parsed.segments.every((seg) =>
      safePrefixes.some((p) => seg === p || seg.startsWith(`${p} `)),
    );
    if (allSafe) {
      return { risk: 'low', reason: 'Read-only operation', requiresApproval: false };
    }

    return { risk: 'medium', reason: 'Requires approval by default policy', requiresApproval: true };
  }
}
