import { z } from 'zod';
import { spawn } from 'child_process';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from '../filesystem/path-security.js';
import { PolicyEngine, splitCommandSegments } from '../policy-engine.js';
import { scrubEnv } from '../env-scrubber.js';
import { buildHardenedGitArgs, buildHardenedGitEnv, redactGitOutput } from '../git/git-hardening.js';
import { executeInDockerSandbox } from './docker-sandbox.js';

function tryExtractStandaloneGitArgs(command: string): string[] | undefined {
  const trimmed = command.trim();
  const parsed = splitCommandSegments(trimmed);
  if (
    parsed.segments.length !== 1 ||
    parsed.hasAmbiguity ||
    parsed.hasRedirection ||
    parsed.hasSubshell ||
    parsed.hasWrapper ||
    parsed.unclosedQuote
  ) {
    return undefined;
  }
  const tokens = trimmed.split(/ +/).filter(Boolean);
  if (tokens.length === 0) return undefined;
  const cmd = tokens[0]!.toLowerCase();
  if (cmd !== 'git' && cmd !== 'git.exe') {
    return undefined;
  }
  return tokens.slice(1);
}

export const ExecuteCommandInput = z.object({
  command: z.string(),
  cwd: z.string().optional().default('.'),
  timeout: z.number().optional().default(30000),
});

export const executeCommandTool = (policyEngine: PolicyEngine): Tool => ({
  name: 'execute_command',
  description: 'Execute a shell command within workspace.',
  inputSchema: ExecuteCommandInput,
  policy: { 
    riskLevel: 'medium', 
    requiresApproval: true,
    filesystemAccess: true,
    networkAccess: true,
    destructive: true,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { command, cwd, timeout } = ExecuteCommandInput.parse(input);
    
    const decision = policyEngine.evaluateCommand(command, context.workspaceDir);
    if (decision === 'block' || decision === 'deny') {
      return { success: false, output: '', error: `Command ${decision}ed by policy.`, durationMs: Date.now() - startTime };
    }

    try {
      const safeCwd = resolveSafePath(cwd, context.workspaceDir);

      if (context.sandbox) {
        return await executeInDockerSandbox({
          command,
          workspaceDir: safeCwd,
          image: context.sandboxImage,
          timeoutMs: timeout,
          signal: context.signal,
        });
      }

      return new Promise((resolve) => {
        const standaloneGitArgs = tryExtractStandaloneGitArgs(command);
        const proc = standaloneGitArgs
          ? spawn('git', buildHardenedGitArgs(standaloneGitArgs, safeCwd), {
              shell: false,
              cwd: safeCwd,
              signal: context.signal,
              env: buildHardenedGitEnv(process.env),
            })
          : spawn(command, {
              shell: true,
              cwd: safeCwd,
              signal: context.signal,
              env: /\bgit\b/i.test(command)
                ? buildHardenedGitEnv(process.env)
                : scrubEnv(process.env),
            });
        let stdout = '';
        let stderr = '';
        
        const timeoutId = setTimeout(() => {
          proc.kill();
          resolve({ success: false, output: '', error: 'Command timed out.', durationMs: Date.now() - startTime });
        }, timeout);

        proc.stdout.on('data', (d) => stdout += d.toString());
        proc.stderr.on('data', (d) => stderr += d.toString());
        
        proc.on('close', (code) => {
          clearTimeout(timeoutId);
          const rawCombined =
            stdout && stderr
              ? `${stdout.endsWith('\n') ? stdout : `${stdout}\n`}${stderr}`
              : stdout || stderr;
          const combinedOutput =
            standaloneGitArgs || /\bgit\b/i.test(command)
              ? redactGitOutput(rawCombined)
              : rawCombined;
          resolve({
            success: code === 0,
            output: combinedOutput,
            error: code !== 0 ? `Command exited with code ${code}` : undefined,
            durationMs: Date.now() - startTime,
            metadata: { exitCode: code }
          });
        });
        
        proc.on('error', (err) => {
          clearTimeout(timeoutId);
          resolve({ success: false, output: '', error: `Command error: ${err.message}`, durationMs: Date.now() - startTime });
        });
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, output: '', error: `Failed to execute command: ${msg}`, durationMs: Date.now() - startTime };
    }
  }
});
