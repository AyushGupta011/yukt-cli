import { z } from 'zod';
import * as pathMod from 'path';
import { glob } from 'glob';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { assertSafeGlobPattern } from './glob-safety.js';
import { isPathWithinWorkspace, isSensitiveFile, resolveSafePath } from './path-security.js';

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
      assertSafeGlobPattern(pattern);
      const safePath = resolveSafePath(path, context.workspaceDir);
      
      const files = await glob(pattern, {
        cwd: safePath,
        ignore: [
          'node_modules/**',
          '.git/**',
          '**/.env',
          '**/.env.*',
          '**/*.pem',
          '**/*.key',
          '**/id_rsa*',
          '**/id_ed25519*',
          '**/credentials.json',
          '**/.ssh/**',
          '**/.yukt/**',
          '**/.aws/**',
        ],
        nodir: true,
        dot: true,
      });

      const safeFiles = files.filter((rel) => {
        const full = pathMod.join(safePath, rel);
        return isPathWithinWorkspace(full, context.workspaceDir) && !isSensitiveFile(full);
      });

      const results = safeFiles.slice(0, maxResults);
      return { success: true, output: JSON.stringify(results), durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, output: '', error: `Failed to search files: ${msg}`, durationMs: Date.now() - startTime };
    }
  }
};
