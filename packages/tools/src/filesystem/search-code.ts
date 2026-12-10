import { z } from 'zod';
import * as pathMod from 'path';
import { spawn } from 'child_process';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { isSensitiveFile, resolveSafePath } from './path-security.js';
import { scrubEnv } from '../env-scrubber.js';

export const SearchCodeInput = z.object({
  query: z.string(),
  path: z.string().optional().default('.'),
  caseSensitive: z.boolean().optional().default(false),
  maxResults: z.number().optional().default(50),
  filePattern: z.string().optional(),
});

export const searchCodeTool: Tool = {
  name: 'search_code',
  description: 'Search file contents using grep/ripgrep style.',
  inputSchema: SearchCodeInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: false,
    filesystemAccess: true,
    networkAccess: false,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { query, path, caseSensitive, maxResults, filePattern } = SearchCodeInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir);
      
      // Simple fallback using git grep if ripgrep isn't available, or simple grep
      const args = ['-rn'];
      if (!caseSensitive) args.push('-i');
      if (filePattern) {
        args.push('--include', filePattern);
      }
      // ignoring common dirs
      args.push('--exclude-dir', 'node_modules', '--exclude-dir', '.git');
      args.push(query, '.');

      return new Promise((resolve) => {
        const proc = spawn('grep', args, {
          cwd: safePath,
          shell: true,
          env: scrubEnv(process.env),
        });
        let stdout = '';
        let stderr = '';
        
        proc.stdout.on('data', (d) => stdout += d.toString());
        proc.stderr.on('data', (d) => stderr += d.toString());
        
        proc.on('close', (code) => {
          if (code !== 0 && stdout === '') {
            resolve({ success: false, output: '', error: stderr || 'No matches found.', durationMs: Date.now() - startTime });
            return;
          }
          const lines = stdout
            .split('\n')
            .filter(Boolean)
            .filter((line) => {
              const filePart = line.split(':')[0] ?? '';
              return !isSensitiveFile(pathMod.resolve(safePath, filePart));
            })
            .slice(0, maxResults);
          resolve({ success: true, output: lines.join('\n'), durationMs: Date.now() - startTime });
        });
      });
      
    } catch (err: any) {
      return { success: false, output: '', error: `Failed to search code: ${err.message}`, durationMs: Date.now() - startTime };
    }
  }
};
