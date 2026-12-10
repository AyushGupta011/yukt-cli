import fs from 'fs/promises';
import path from 'path';
import { GitIgnoreFilter } from './gitignore.js';

export interface FileMetadata {
  path: string;
  relativePath: string;
  size: number;
  extension: string;
  language?: string;
  isTest: boolean;
  isConfig: boolean;
  lastModified: Date;
}

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.ts': 'typescript',
  '.js': 'javascript',
  '.json': 'json',
  '.md': 'markdown',
  '.py': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.yml': 'yaml',
  '.yaml': 'yaml'
};

export class RepositoryScanner {
  private gitignore: GitIgnoreFilter;

  constructor(private workspaceDir: string) {
    this.gitignore = new GitIgnoreFilter(workspaceDir);
  }

  async scan(): Promise<FileMetadata[]> {
    await this.gitignore.load();
    const files: FileMetadata[] = [];
    await this.walk(this.workspaceDir, files);
    return files;
  }

  private async walk(dir: string, files: FileMetadata[]): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      
      if (this.gitignore.isIgnored(fullPath)) {
        continue;
      }

      if (entry.isDirectory()) {
        await this.walk(fullPath, files);
      } else if (entry.isFile()) {
        try {
          const stats = await fs.stat(fullPath);
          const ext = path.extname(fullPath);
          const relativePath = path.relative(this.workspaceDir, fullPath);
          
          files.push({
            path: fullPath,
            relativePath,
            size: stats.size,
            extension: ext,
            language: EXTENSION_LANGUAGE_MAP[ext],
            isTest: this.isTestFile(entry.name),
            isConfig: this.isConfigFile(entry.name),
            lastModified: stats.mtime
          });
        } catch (_e) {
          // Skip unreadable files
        }
      }
    }
  }

  private isTestFile(filename: string): boolean {
    return /\\.test\\.|\\.spec\\.|_test\\./.test(filename) || filename.startsWith('test_');
  }

  private isConfigFile(filename: string): boolean {
    return filename.endsWith('config.js') || 
           filename.endsWith('config.ts') || 
           filename === 'package.json' || 
           filename === 'tsconfig.json';
  }
}
