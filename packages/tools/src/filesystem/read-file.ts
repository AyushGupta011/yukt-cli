import { z } from 'zod';
import * as fs from 'fs/promises';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from './path-security.js';

export const ReadFileInput = z.object({
  path: z.string(),
  startLine: z.number().optional(),
  endLine: z.number().optional(),
});

export const readFileTool: Tool = {
  name: 'read_file',
  description: 'Read a file within the workspace.',
  inputSchema: ReadFileInput,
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
    const { path, startLine, endLine } = ReadFileInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir);
      const content = await fs.readFile(safePath, 'utf8');
      
      if (startLine !== undefined || endLine !== undefined) {
        const lines = content.split('\n');
        const start = startLine ? Math.max(1, startLine) - 1 : 0;
        const end = endLine ? Math.min(lines.length, endLine) : lines.length;
        const sliced = lines.slice(start, end).join('\n');
        return { success: true, output: sliced, durationMs: Date.now() - startTime };
      }
      
      return { success: true, output: content, durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, output: '', error: `Failed to read file: ${msg}`, durationMs: Date.now() - startTime };
    }
  }
};
