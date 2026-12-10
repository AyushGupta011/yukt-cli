import fs from 'fs/promises';
import path from 'path';
import picomatch from 'picomatch';

export class GitIgnoreFilter {
  private patterns: string[] = [];
  private matcher: picomatch.Matcher = () => false;

  constructor(private workspaceDir: string) {}

  async load(): Promise<void> {
    try {
      const gitignorePath = path.join(this.workspaceDir, '.gitignore');
      const content = await fs.readFile(gitignorePath, 'utf-8');
      
      this.patterns = content
        .split('\\n')
        .map(line => line.trim())
        .filter(line => line && !line.startsWith('#'))
        .map(pattern => {
          if (pattern.startsWith('/')) {
            return pattern.slice(1);
          }
          return `**/${pattern}`;
        });
      
      // Also add standard ignores
      this.patterns.push('**/.git/**', '**/node_modules/**');

      this.matcher = picomatch(this.patterns, { dot: true });
    } catch (_error) {
      // If .gitignore doesn't exist, just use defaults
      this.patterns = ['**/.git/**', '**/node_modules/**'];
      this.matcher = picomatch(this.patterns, { dot: true });
    }
  }

  isIgnored(filePath: string): boolean {
    const relativePath = path.relative(this.workspaceDir, filePath).replace(/\\\\/g, '/');
    return this.matcher(relativePath);
  }
}
