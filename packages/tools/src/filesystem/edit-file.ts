import { z } from 'zod';
import * as fs from 'fs/promises';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from './path-security.js';

export const EditFileInput = z.object({
  path: z.string(),
  edits: z.array(z.object({
    oldText: z.string(),
    newText: z.string(),
  })),
});

export const editFileTool: Tool = {
  name: 'edit_file',
  description: 'Edit a file using search and replace.',
  inputSchema: EditFileInput,
  policy: { 
    riskLevel: 'low', 
    requiresApproval: true,
    filesystemAccess: true,
    networkAccess: false,
    destructive: true,
    timeoutMs: 30000,
    maxOutputBytes: 1048576
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { path, edits } = EditFileInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir);
      let content = await fs.readFile(safePath, 'utf8');
      
      for (let i = 0; i < edits.length; i++) {
        const edit = edits[i];
        if (!edit) continue;
        const { oldText, newText } = edit;
        if (!content.includes(oldText)) {
          return { success: false, output: '', error: `Edit ${i+1} failed: oldText not found in file.`, durationMs: Date.now() - startTime };
        }
        content = content.replace(oldText, newText);
      }
      
      await fs.writeFile(safePath, content, 'utf8');
      return { success: true, output: `File edited successfully.`, durationMs: Date.now() - startTime };
    } catch (err: any) {
      return { success: false, output: '', error: `Failed to edit file: ${err.message}`, durationMs: Date.now() - startTime };
    }
  }
};
