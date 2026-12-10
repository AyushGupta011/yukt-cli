import { z } from 'zod';
import { glob } from 'glob';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from './path-security.js';

export const SearchFilesInput = z.object({
  pattern: z.string(),
  path: z.string().optional().default('.'),
  maxResults: z.number().optional().default(50),
});

export const searchFilesTool: Tool = {
  name: 'search_files',
  description: 'Search for files by name pattern within workspace.',
  inputSchema: SearchFilesInput,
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
    const { pattern, path, maxResults } = SearchFilesInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir);
      
      const files = await glob(pattern, {
        cwd: safePath,
        ignore: ['node_modules/**', '.git/**'],
        nodir: true,
      });
      
      const results = files.slice(0, maxResults);
      return { success: true, output: JSON.stringify(results), durationMs: Date.now() - startTime };
    } catch (err: any) {
      return { success: false, output: '', error: `Failed to search files: ${err.message}`, durationMs: Date.now() - startTime };
    }
  }
};
