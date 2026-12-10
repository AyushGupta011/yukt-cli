import { z } from 'zod';
import * as fs from 'fs/promises';
import * as pathMod from 'path';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from './path-security.js';

export const WriteFileInput = z.object({
  path: z.string(),
  content: z.string(),
});

export const writeFileTool: Tool = {
  name: 'write_file',
  description: 'Write content to a file within the workspace.',
  inputSchema: WriteFileInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: true,
    filesystemAccess: true,
    networkAccess: false,
    destructive: true,
    timeoutMs: 30000,
    maxOutputBytes: 1024 * 1024
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { path, content } = WriteFileInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir);
      await fs.mkdir(pathMod.dirname(safePath), { recursive: true });
      await fs.writeFile(safePath, content, 'utf8');
      
      return { 
        success: true, 
        output: `File written successfully to ${path}`,
        durationMs: Date.now() - startTime 
      };
    } catch (err: any) {
      return { 
        success: false, 
        output: '',
        error: `Failed to write file: ${err.message}`,
        durationMs: Date.now() - startTime 
      };
    }
  }
};
