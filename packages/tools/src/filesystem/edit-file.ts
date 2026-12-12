import { z } from 'zod';
import * as fs from 'fs/promises';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { resolveSafePath } from './path-security.js';
import { atomicWriteFile, createUnifiedDiff } from './diff-utils.js';

export const EditFileInput = z.object({
  path: z.string(),
  edits: z
    .array(
      z.object({
        oldText: z.string(),
        newText: z.string(),
      }),
    )
    .min(1),
});

interface MatchLocation {
  index: number;
  line: number;
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

function findMatches(haystack: string, needle: string): MatchLocation[] {
  const matches: MatchLocation[] = [];
  if (!needle) return matches;
  let pos = 0;
  while (pos <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) break;
    matches.push({ index: idx, line: lineNumberAt(haystack, idx) });
    pos = idx + needle.length;
  }
  return matches;
}

function findClosestLineHint(haystack: string, needle: string): number | undefined {
  const firstLine = needle
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (!firstLine) return undefined;
  const lines = haystack.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]!.includes(firstLine)) {
      return i + 1;
    }
  }
  return undefined;
}

export const editFileTool: Tool = {
  name: 'edit_file',
  description: 'Edit a file using exact-match search and replace with uniqueness check.',
  inputSchema: EditFileInput,
  policy: {
    riskLevel: 'low',
    requiresApproval: true,
    filesystemAccess: true,
    networkAccess: false,
    destructive: true,
    timeoutMs: 30000,
    maxOutputBytes: 1048576,
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { path, edits } = EditFileInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir, { forWrite: true });
      const original = await fs.readFile(safePath, 'utf8');
      let content = original;

      for (let i = 0; i < edits.length; i++) {
        const edit = edits[i];
        if (!edit) continue;
        const { oldText, newText } = edit;
        if (!oldText) {
          return {
            success: false,
            output: '',
            error: `Edit ${i + 1} failed: oldText must not be empty.`,
            durationMs: Date.now() - startTime,
          };
        }

        let effectiveOld = oldText;
        let effectiveNew = newText;
        let matches = findMatches(content, effectiveOld);

        if (matches.length === 0 && content.includes('\r\n') && !oldText.includes('\r\n')) {
          const crlfOld = oldText.replace(/\n/g, '\r\n');
          const crlfMatches = findMatches(content, crlfOld);
          if (crlfMatches.length > 0) {
            effectiveOld = crlfOld;
            effectiveNew = newText.replace(/\r?\n/g, '\r\n');
            matches = crlfMatches;
          }
        }

        if (matches.length === 0) {
          const hintLine = findClosestLineHint(content, oldText);
          const hintSuffix = hintLine ? ` Similar line found near line ${hintLine}.` : '';
          return {
            success: false,
            output: '',
            error: `Edit ${i + 1} failed: oldText not found in ${path} (0 matches).${hintSuffix}`,
            durationMs: Date.now() - startTime,
          };
        }

        if (matches.length > 1) {
          const linesList = matches.map((m) => m.line).join(', ');
          return {
            success: false,
            output: '',
            error: `Edit ${i + 1} failed: oldText matched ${matches.length} times in ${path} (lines ${linesList}); exact match must be unique.`,
            durationMs: Date.now() - startTime,
          };
        }

        const matchIdx = matches[0]!.index;
        // Slice concatenation avoids String.prototype.replace special `$` replacement patterns
        content =
          content.slice(0, matchIdx) + effectiveNew + content.slice(matchIdx + effectiveOld.length);
      }

      await atomicWriteFile(safePath, content);
      const diff = createUnifiedDiff(path, original, content, false);
      return {
        success: true,
        output: diff,
        durationMs: Date.now() - startTime,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        output: '',
        error: `Failed to edit file: ${msg}`,
        durationMs: Date.now() - startTime,
      };
    }
  },
};
