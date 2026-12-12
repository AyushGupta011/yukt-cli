import { z } from 'zod';
import * as fs from 'fs/promises';
import * as pathMod from 'path';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { assertSafeGlobPattern } from './glob-safety.js';
import { canonicalizePath, resolveSafePath, isIgnoredPath, isPathWithinWorkspace, isSensitiveFile } from './path-security.js';

export const ListDirectoryInput = z.object({
  path: z.string(),
  recursive: z.boolean().optional().default(false),
  maxDepth: z.number().optional().default(3),
  pattern: z.string().optional(),
});

function simpleGlobMatch(target: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`, 'i').test(target);
}

export const listDirectoryTool: Tool = {
  name: 'list_directory',
  description: 'List directory contents within workspace.',
  inputSchema: ListDirectoryInput,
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
    const { path, recursive, maxDepth, pattern } = ListDirectoryInput.parse(input);
    try {
      if (pattern !== undefined) {
        assertSafeGlobPattern(pattern);
      }
      const canonicalWorkspace = canonicalizePath(context.workspaceDir);
      const safePath = resolveSafePath(path, context.workspaceDir);
      
      const results: string[] = [];
      
      async function walk(dir: string, depth: number) {
        if (depth > maxDepth) return;
        const entries = await fs.readdir(dir, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = pathMod.join(dir, entry.name);
          if (!isPathWithinWorkspace(fullPath, context.workspaceDir)) continue;
          if (isSensitiveFile(fullPath)) continue;
          const relPath = pathMod.relative(canonicalWorkspace, fullPath);
          if (isIgnoredPath(relPath)) continue;
          const normalizedRel = relPath.replace(/\\/g, '/');
          if (!pattern || simpleGlobMatch(entry.name, pattern) || simpleGlobMatch(normalizedRel, pattern)) {
            results.push(relPath + (entry.isDirectory() ? '/' : ''));
          }
          if (recursive && entry.isDirectory()) {
            await walk(fullPath, depth + 1);
          }
        }
      }
      
      await walk(safePath, 1);
      return { success: true, output: JSON.stringify(results), durationMs: Date.now() - startTime };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { success: false, output: '', error: `Failed to list directory: ${msg}`, durationMs: Date.now() - startTime };
    }
  }
};
