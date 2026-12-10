import { z } from 'zod';
import * as fsp from 'fs/promises';
import * as pathMod from 'path';
import { glob } from 'glob';
import { Tool, ToolContext } from '../types.js';
import { ToolResult } from '@yukt/shared';
import { isPathWithinWorkspace, isSensitiveFile, resolveSafePath } from './path-security.js';

export const SearchCodeInput = z.object({
  query: z.string(),
  path: z.string().optional().default('.'),
  caseSensitive: z.boolean().optional().default(false),
  maxResults: z.number().optional().default(50),
  filePattern: z.string().optional(),
});

const DEFAULT_IGNORED_GLOBS = [
  '**/.git/**',
  '**/node_modules/**',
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
];

async function loadGitignoreGlobs(dir: string): Promise<string[]> {
  try {
    const content = await fsp.readFile(pathMod.join(dir, '.gitignore'), 'utf8');
    const patterns: string[] = [];
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('!')) continue;
      const anchored = line.startsWith('/');
      const cleaned = (anchored ? line.slice(1) : line).replace(/\/+$/, '');
      if (!cleaned) continue;
      if (anchored) {
        patterns.push(cleaned, `${cleaned}/**`);
      } else if (cleaned.includes('/')) {
        patterns.push(cleaned, `${cleaned}/**`, `**/${cleaned}`, `**/${cleaned}/**`);
      } else {
        patterns.push(`**/${cleaned}`, `**/${cleaned}/**`);
      }
    }
    return patterns;
  } catch {
    return [];
  }
}

function buildLineMatcher(query: string, caseSensitive: boolean): (line: string) => boolean {
  if (!query) return () => false;
  const literalNeedle = caseSensitive ? query : query.toLowerCase();
  let regex: RegExp | null = null;
  try {
    regex = new RegExp(query, caseSensitive ? '' : 'i');
  } catch {
    regex = null;
  }
  return (line: string) => {
    const haystack = caseSensitive ? line : line.toLowerCase();
    if (haystack.includes(literalNeedle)) return true;
    return regex ? regex.test(line) : false;
  };
}

function isBinaryBuffer(buf: Buffer): boolean {
  const checkLen = Math.min(buf.length, 8192);
  for (let i = 0; i < checkLen; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

export const searchCodeTool: Tool = {
  name: 'search_code',
  description: 'Search file contents within the workspace (gitignore-aware, cross-platform).',
  inputSchema: SearchCodeInput,
  policy: {
    riskLevel: 'low',
    requiresApproval: false,
    filesystemAccess: true,
    networkAccess: false,
    destructive: false,
    timeoutMs: 30000,
    maxOutputBytes: 1048576,
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const { query, path, caseSensitive, maxResults, filePattern } = SearchCodeInput.parse(input);
    try {
      const safePath = resolveSafePath(path, context.workspaceDir);
      const rootIgnores = await loadGitignoreGlobs(context.workspaceDir);
      const subIgnores =
        pathMod.resolve(safePath) !== pathMod.resolve(context.workspaceDir)
          ? await loadGitignoreGlobs(safePath)
          : [];

      const ignorePatterns = [...DEFAULT_IGNORED_GLOBS, ...rootIgnores, ...subIgnores];
      const normalizedFilePattern = filePattern
        ? filePattern.replace(/\\/g, '/')
        : '**/*';
      const globPattern =
        filePattern && !normalizedFilePattern.includes('/')
          ? `**/${normalizedFilePattern}`
          : normalizedFilePattern;

      const candidateFiles = await glob(globPattern, {
        cwd: safePath,
        ignore: ignorePatterns,
        nodir: true,
        dot: true,
      });

      candidateFiles.sort();
      const matchesLine = buildLineMatcher(query, caseSensitive);
      const outputLines: string[] = [];

      for (const rel of candidateFiles) {
        if (outputLines.length >= maxResults) break;
        const fullPath = pathMod.join(safePath, rel);
        if (!isPathWithinWorkspace(fullPath, context.workspaceDir)) continue;
        if (isSensitiveFile(fullPath)) continue;

        let buf: Buffer;
        try {
          buf = await fsp.readFile(fullPath);
        } catch {
          continue;
        }
        if (isBinaryBuffer(buf)) continue;

        const text = buf.toString('utf8');
        const lines = text.split(/\r?\n/);
        const displayRel = rel.replace(/\\/g, '/');

        for (let idx = 0; idx < lines.length; idx++) {
          const line = lines[idx]!;
          if (matchesLine(line)) {
            outputLines.push(`${displayRel}:${idx + 1}:${line}`);
            if (outputLines.length >= maxResults) break;
          }
        }
      }

      return {
        success: true,
        output: outputLines.join('\n'),
        durationMs: Date.now() - startTime,
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        success: false,
        output: '',
        error: `Failed to search code: ${msg}`,
        durationMs: Date.now() - startTime,
      };
    }
  },
};
