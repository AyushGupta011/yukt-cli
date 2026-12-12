import fs from 'fs/promises';
import path from 'path';
import picomatch from 'picomatch';

export interface GitIgnoreRule {
  negated: boolean;
  dirOnly: boolean;
  matcher: picomatch.Matcher;
}

const ALWAYS_IGNORED_MATCHERS: picomatch.Matcher[] = [
  picomatch(['.git', '**/.git', '.git/**', '**/.git/**', 'node_modules', '**/node_modules', 'node_modules/**', '**/node_modules/**'], {
    dot: true,
  }),
];

function stripUnescapedTrailingSpaces(line: string): string {
  let end = line.length;
  while (end > 0 && line[end - 1] === ' ' && line[end - 2] !== '\\') {
    end--;
  }
  return line.slice(0, end);
}

export function parseGitignoreRules(content: string): GitIgnoreRule[] {
  const rules: GitIgnoreRule[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmedRight = stripUnescapedTrailingSpaces(rawLine.trimStart());
    if (!trimmedRight || trimmedRight.startsWith('#')) continue;

    let negated = false;
    let body = trimmedRight;
    if (body.startsWith('!')) {
      negated = true;
      body = body.slice(1);
    } else if (body.startsWith('\\!') || body.startsWith('\\#')) {
      body = body.slice(1);
    }

    if (!body) continue;

    const dirOnly = body.endsWith('/');
    if (dirOnly) {
      body = body.replace(/\/+$/, '');
    }
    if (!body) continue;

    const anchored = body.startsWith('/');
    if (anchored) {
      body = body.slice(1);
    }
    if (!body) continue;

    const hasInternalSlash = body.includes('/');
    const globPatterns: string[] = [];

    if (anchored || hasInternalSlash) {
      globPatterns.push(body, `${body}/**`);
    } else {
      globPatterns.push(body, `**/${body}`, `${body}/**`, `**/${body}/**`);
    }

    rules.push({
      negated,
      dirOnly,
      matcher: picomatch(globPatterns, { dot: true }),
    });
  }

  return rules;
}

export class GitIgnoreFilter {
  private rules: GitIgnoreRule[] = [];

  constructor(private workspaceDir: string) {}

  async load(): Promise<void> {
    try {
      const gitignorePath = path.join(this.workspaceDir, '.gitignore');
      const content = await fs.readFile(gitignorePath, 'utf-8');
      this.rules = parseGitignoreRules(content);
    } catch (_error) {
      this.rules = [];
    }
  }

  isIgnored(filePath: string): boolean {
    const normalizedWorkspace = this.workspaceDir.replace(/\\/g, '/');
    const normalizedFile = filePath.replace(/\\/g, '/');
    const relativePath = path
      .relative(normalizedWorkspace, normalizedFile)
      .replace(/\\/g, '/')
      .replace(/^\.\//, '');

    if (!relativePath || relativePath === '.' || relativePath.startsWith('..')) {
      return false;
    }

    if (ALWAYS_IGNORED_MATCHERS.some((matcher) => matcher(relativePath))) {
      return true;
    }

    let ignored = false;
    for (const rule of this.rules) {
      if (rule.matcher(relativePath)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  }
}
