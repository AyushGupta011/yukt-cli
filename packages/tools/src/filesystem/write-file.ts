import { z } from 'zod';
import * as fs from 'fs/promises';
import * as pathMod from 'path';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from './path-security.js';
import { atomicWriteFile, createUnifiedDiff } from './diff-utils.js';

export const WriteFileInput = z.object({
  path: z.string(),
  content: z.string(),
  mustNotExist: z.boolean().optional(),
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
    maxOutputBytes: 1024 * 1024,
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { path, content, mustNotExist } = WriteFileInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir, { forWrite: true });
      let previousContent: string | null = null;
      let exists = false;

      try {
        previousContent = await fs.readFile(safePath, 'utf8');
        exists = true;
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT') {
          throw err;
        }
      }

      if (mustNotExist && exists) {
        return {
          success: false,
          output: '',
          error: `Refusing to write file: "${path}" already exists (mustNotExist is true).`,
          durationMs: Date.now() - startTime,
        };
      }

      if (mustNotExist) {
        await fs.mkdir(pathMod.dirname(safePath), { recursive: true });
        await fs.writeFile(safePath, content, { encoding: 'utf8', flag: 'wx' });
      } else {
        await atomicWriteFile(safePath, content);
      }

      const lineCount = content === '' ? 0 : content.replace(/\r\n/g, '\n').split('\n').length;
      const byteCount = Buffer.byteLength(content, 'utf8');
      const actionLabel = exists ? 'Updated' : 'Created';
      const summary = `${actionLabel} ${path} (${lineCount} lines, ${byteCount} bytes)`;
      const diff = createUnifiedDiff(path, previousContent ?? '', content, !exists);

      return {
        success: true,
        output: `${summary}\n${diff}`,
        durationMs: Date.now() - startTime,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        output: '',
        error: `Failed to write file: ${msg}`,
        durationMs: Date.now() - startTime,
      };
    }
  },
};
