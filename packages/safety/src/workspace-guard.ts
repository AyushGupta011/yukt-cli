import * as path from 'path';

export class WorkspaceGuard {
  constructor(private workspaceDir: string) {}
  
  validatePath(filePath: string): { allowed: boolean; reason?: string } {
    const resolvedPath = path.resolve(this.workspaceDir, filePath);
    if (!resolvedPath.startsWith(path.resolve(this.workspaceDir))) {
      return { allowed: false, reason: 'Path traverses outside the workspace directory.' };
    }
    return { allowed: true };
  }
  
  validateCommand(command: string): { allowed: boolean; reason?: string } {
    if (command.includes('cd ..') || command.includes('cd /')) {
       return { allowed: false, reason: 'Command attempts to change directory outside workspace.' };
    }
    return { allowed: true };
  }
}
