import { isSensitiveFile, resolveSafePath } from '@yukt/tools';

export class WorkspaceGuard {
  constructor(private workspaceDir: string) {}

  validatePath(filePath: string): { allowed: boolean; reason?: string } {
    try {
      const resolved = resolveSafePath(filePath, this.workspaceDir, { allowSensitive: true });
      if (isSensitiveFile(filePath) || isSensitiveFile(resolved)) {
        return { allowed: false, reason: 'Access denied: sensitive file is protected by policy.' };
      }
      return { allowed: true };
    } catch (err) {
      return {
        allowed: false,
        reason: err instanceof Error ? err.message : 'Path traverses outside the workspace directory.',
      };
    }
  }

  validateCommand(command: string): { allowed: boolean; reason?: string } {
    if (/(?:^|\s|;|&|\|)cd\s+(?:\.\.|\/|~|[a-zA-Z]:\\)/.test(command)) {
      return { allowed: false, reason: 'Command attempts to change directory outside workspace.' };
    }
    return { allowed: true };
  }
}
