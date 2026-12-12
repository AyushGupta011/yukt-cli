import { z } from 'zod';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { spawn } from 'child_process';
import { buildHardenedGitArgs, buildHardenedGitEnv, redactGitOutput } from './git-hardening.js';

const EmptyInput = z.object({});

async function runGit(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hardenedArgs = buildHardenedGitArgs(args, cwd);
    const proc = spawn('git', hardenedArgs, { cwd, env: buildHardenedGitEnv(process.env) });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => stdout += d.toString());
    proc.stderr.on('data', (d) => stderr += d.toString());
    proc.on('close', (code) => {
      if (code === 0) resolve(redactGitOutput(stdout));
      else reject(new Error(redactGitOutput(stderr) || 'Git command failed'));
    });
  });
}

export const gitStatusTool: Tool = {
  name: 'git_status',
  description: 'Shows branch + modified/staged/untracked files.',
  inputSchema: EmptyInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: false,
    filesystemAccess: true,
    networkAccess: false,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(_input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    try {
      const data = await runGit(['status'], context.workspaceDir);
      return { success: true, output: data, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      return { success: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - startTime };
    }
  }
};

export const gitDiffTool: Tool = {
  name: 'git_diff',
  description: 'Shows diff of working tree or staged.',
  inputSchema: EmptyInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: false,
    filesystemAccess: true,
    networkAccess: false,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(_input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    try {
      const data = await runGit(['diff'], context.workspaceDir);
      return { success: true, output: data, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      return { success: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - startTime };
    }
  }
};

export const gitLogTool: Tool = {
  name: 'git_log',
  description: 'Shows recent commits (default 20).',
  inputSchema: EmptyInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: false,
    filesystemAccess: true,
    networkAccess: false,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(_input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    try {
      const data = await runGit(['log', '-n', '20'], context.workspaceDir);
      return { success: true, output: data, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      return { success: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - startTime };
    }
  }
};

export const gitBranchTool: Tool = {
  name: 'git_branch',
  description: 'Lists branches.',
  inputSchema: EmptyInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: false,
    filesystemAccess: true,
    networkAccess: false,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(_input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    try {
      const data = await runGit(['branch', '-a'], context.workspaceDir);
      return { success: true, output: data, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      return { success: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - startTime };
    }
  }
};

export const GitCommitInput = z.object({
  message: z.string(),
});

export const gitCommitTool: Tool = {
  name: 'git_commit',
  description: 'Commit changes.',
  inputSchema: GitCommitInput,
  policy: { 
    riskLevel: 'medium', 
    requiresApproval: true,
    filesystemAccess: true,
    networkAccess: false,
    destructive: true,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(_input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { message } = GitCommitInput.parse(_input);
    try {
      const data = await runGit(['commit', '-m', message], context.workspaceDir);
      return { success: true, output: data, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      return { success: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - startTime };
    }
  }
};

export const gitPushTool: Tool = {
  name: 'git_push',
  description: 'Push commits to remote.',
  inputSchema: EmptyInput,
  policy: { 
    riskLevel: 'high', 
    requiresApproval: true,
    filesystemAccess: true,
    networkAccess: true,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(_input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    try {
      const data = await runGit(['push'], context.workspaceDir);
      return { success: true, output: data, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      return { success: false, output: '', error: err instanceof Error ? err.message : String(err), durationMs: Date.now() - startTime };
    }
  }
};
