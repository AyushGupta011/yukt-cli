import { execFile } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { getBackupsDir } from '@yukt/config';
import { buildHardenedGitArgs, buildHardenedGitEnv } from '@yukt/tools';
import { CheckpointRecord, CheckpointRepository } from '@yukt/storage';

const execFileAsync = promisify(execFile);

export interface SnapshotResult {
  created: boolean;
  snapshotId?: string;
  ref?: string;
  isGit: boolean;
  warning?: string;
}

export interface RestoreResult {
  restored: boolean;
  snapshotId?: string;
  isGit: boolean;
  restoredFiles: string[];
  deletedFiles: string[];
  message: string;
}

interface NonGitBackupEntry {
  relPath: string;
  existed: boolean;
  backupFile?: string;
  originalContent?: string;
}

interface NonGitManifest {
  snapshotId: string;
  description: string;
  createdAt: string;
  entries: NonGitBackupEntry[];
}

const MODIFYING_TOOLS = new Set(['write_file', 'edit_file', 'create_file', 'execute_command']);

export function isModifyingToolCall(toolName: string, args?: Record<string, unknown>): boolean {
  if (!MODIFYING_TOOLS.has(toolName)) return false;
  if (toolName === 'execute_command' && args && typeof args.command === 'string') {
    const cmd = args.command.trim();
    if (/^(?:ls|dir|pwd|git\s+status|git\s+diff|git\s+log)\b/i.test(cmd) && !/[;|&><`$]/.test(cmd)) {
      return false;
    }
  }
  return true;
}

function extractTargetPath(args?: Record<string, unknown>): string | undefined {
  if (!args) return undefined;
  if (typeof args.path === 'string' && args.path.trim()) return args.path.trim();
  if (typeof args.file_path === 'string' && args.file_path.trim()) return args.file_path.trim();
  return undefined;
}

export class WorkspaceSnapshotManager {
  private isGitRepoCache?: boolean;
  private initialSnapshotRef?: string;
  private snapshotStack: Array<{ id: string; ref: string; isGit: boolean }> = [];
  private nonGitWarned = false;
  private initialNonGitOriginals = new Map<string, { existed: boolean; content?: string }>();
  private currentTurnBackup?: NonGitManifest;

  constructor(
    private sessionId: string,
    private workspaceDir: string,
    private options?: {
      configDir?: string;
      checkpointRepo?: CheckpointRepository;
      onWarn?: (message: string) => void;
    },
  ) {}

  getInitialSnapshotRef(): string | undefined {
    return this.initialSnapshotRef;
  }

  hydrateFromRecords(records: CheckpointRecord[], initialRef?: string): void {
    // CheckpointRepository returns DESC; reverse for chronological stack
    const ordered = [...records].reverse();
    this.snapshotStack = ordered.map((r) => ({
      id: r.id,
      ref: r.gitRef,
      isGit: !r.gitRef.startsWith('backup:'),
    }));
    this.initialSnapshotRef = initialRef || this.snapshotStack[0]?.ref;
  }

  private async runGit(args: string[], extraEnv?: Record<string, string>): Promise<string> {
    const { stdout } = await execFileAsync('git', buildHardenedGitArgs(args, this.workspaceDir), {
      cwd: this.workspaceDir,
      env: buildHardenedGitEnv(process.env, extraEnv),
      maxBuffer: 20 * 1024 * 1024,
    });
    return stdout;
  }

  async isGitRepository(): Promise<boolean> {
    if (this.isGitRepoCache !== undefined) return this.isGitRepoCache;
    try {
      const out = await this.runGit(['rev-parse', '--is-inside-work-tree']);
      this.isGitRepoCache = out.trim() === 'true';
    } catch {
      this.isGitRepoCache = false;
    }
    return this.isGitRepoCache;
  }

  private async hasGitHead(): Promise<boolean> {
    try {
      await this.runGit(['rev-parse', '--verify', 'HEAD']);
      return true;
    } catch {
      return false;
    }
  }

  private async withTempIndex<T>(fn: (indexFile: string, env: Record<string, string>) => Promise<T>): Promise<T> {
    const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'yukt-git-idx-'));
    const indexFile = path.join(tmpDir, 'index');
    try {
      const realGitIndex = path.join(this.workspaceDir, '.git', 'index');
      if (fs.existsSync(realGitIndex)) {
        await fsp.copyFile(realGitIndex, indexFile);
      }
      return await fn(indexFile, { GIT_INDEX_FILE: indexFile });
    } finally {
      await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async createGitSnapshot(description: string): Promise<SnapshotResult> {
    const snapshotId = randomUUID();
    const safeSession = this.sessionId.replace(/[^a-zA-Z0-9._-]/g, '_');
    const refName = `refs/yukt/snapshots/${safeSession}/${snapshotId}`;

    const commitSha = await this.withTempIndex(async (_idx, env) => {
      await this.runGit(['add', '-A', '--', '.'], env);
      const treeSha = (await this.runGit(['write-tree'], env)).trim();
      const hasHead = await this.hasGitHead();
      const commitArgs = hasHead
        ? ['commit-tree', treeSha, '-p', 'HEAD', '-m', `yukt snapshot: ${description}`]
        : ['commit-tree', treeSha, '-m', `yukt snapshot: ${description}`];
      const sha = (
        await this.runGit(commitArgs, {
          ...env,
          GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || 'Yukt Snapshot',
          GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || 'snapshot@yukt.local',
          GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || 'Yukt Snapshot',
          GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || 'snapshot@yukt.local',
        })
      ).trim();
      await this.runGit(['update-ref', refName, sha]);
      return sha;
    });

    if (!this.initialSnapshotRef) {
      this.initialSnapshotRef = commitSha;
    }
    this.snapshotStack.push({ id: snapshotId, ref: commitSha, isGit: true });
    this.options?.checkpointRepo?.create({
      id: snapshotId,
      sessionId: this.sessionId,
      gitRef: commitSha,
      filesChanged: [],
      description,
    });

    return {
      created: true,
      snapshotId,
      ref: commitSha,
      isGit: true,
    };
  }

  private getBackupSnapshotDir(snapshotId: string): string {
    const safeSession = this.sessionId.replace(/[^a-zA-Z0-9._-]/g, '_');
    return path.join(getBackupsDir(this.options?.configDir), safeSession, snapshotId);
  }

  private async recordNonGitFileBackup(manifest: NonGitManifest, relPath: string): Promise<void> {
    const normalizedRel = relPath.replace(/\\/g, '/');
    if (manifest.entries.some((e) => e.relPath === normalizedRel)) {
      return;
    }
    const absPath = path.resolve(this.workspaceDir, relPath);
    const snapshotDir = this.getBackupSnapshotDir(manifest.snapshotId);
    await fsp.mkdir(snapshotDir, { recursive: true });

    let existed = false;
    let content: string | undefined;
    let backupFile: string | undefined;
    if (fs.existsSync(absPath)) {
      const st = await fsp.stat(absPath);
      if (st.isFile()) {
        existed = true;
        const buf = await fsp.readFile(absPath);
        content = buf.toString('utf8');
        backupFile = `${randomUUID()}.bak`;
        await fsp.writeFile(path.join(snapshotDir, backupFile), buf);
      }
    }

    if (!this.initialNonGitOriginals.has(normalizedRel)) {
      this.initialNonGitOriginals.set(normalizedRel, { existed, content });
    }

    manifest.entries.push({
      relPath: normalizedRel,
      existed,
      backupFile,
    });
    await fsp.writeFile(
      path.join(snapshotDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
  }

  private async createNonGitSnapshot(
    description: string,
    targetPaths: string[],
  ): Promise<SnapshotResult> {
    let warning: string | undefined;
    if (!this.nonGitWarned) {
      this.nonGitWarned = true;
      warning =
        'Not a git repository — falling back to local file backups for /undo and /diff.';
      this.options?.onWarn?.(warning);
    }

    const snapshotId = randomUUID();
    const manifest: NonGitManifest = {
      snapshotId,
      description,
      createdAt: new Date().toISOString(),
      entries: [],
    };
    const snapshotDir = this.getBackupSnapshotDir(snapshotId);
    await fsp.mkdir(snapshotDir, { recursive: true });
    await fsp.writeFile(
      path.join(snapshotDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8',
    );
    this.currentTurnBackup = manifest;

    for (const rel of targetPaths) {
      await this.recordNonGitFileBackup(manifest, rel);
    }

    const ref = `backup:${snapshotId}`;
    if (!this.initialSnapshotRef) {
      this.initialSnapshotRef = ref;
    }
    this.snapshotStack.push({ id: snapshotId, ref, isGit: false });
    this.options?.checkpointRepo?.create({
      id: snapshotId,
      sessionId: this.sessionId,
      gitRef: ref,
      filesChanged: targetPaths,
      description,
    });

    return {
      created: true,
      snapshotId,
      ref,
      isGit: false,
      warning,
    };
  }

  async prepareBeforeToolCall(
    toolName: string,
    args?: Record<string, unknown>,
  ): Promise<SnapshotResult> {
    if (!isModifyingToolCall(toolName, args)) {
      return { created: false, isGit: await this.isGitRepository() };
    }

    const isGit = await this.isGitRepository();
    if (isGit) {
      // Create session snapshot before first modifying tool call (never touching HEAD/branch)
      if (this.snapshotStack.length === 0) {
        return this.createGitSnapshot(`Before ${toolName}`);
      }
      return {
        created: false,
        snapshotId: this.snapshotStack[this.snapshotStack.length - 1]?.id,
        ref: this.snapshotStack[this.snapshotStack.length - 1]?.ref,
        isGit: true,
      };
    }

    const targetPath = extractTargetPath(args);
    if (!this.currentTurnBackup) {
      return this.createNonGitSnapshot(
        `Before ${toolName}`,
        targetPath ? [targetPath] : [],
      );
    }
    if (targetPath) {
      await this.recordNonGitFileBackup(this.currentTurnBackup, targetPath);
    }
    return {
      created: false,
      snapshotId: this.currentTurnBackup.snapshotId,
      ref: `backup:${this.currentTurnBackup.snapshotId}`,
      isGit: false,
    };
  }

  async createCheckpointSnapshot(description: string): Promise<SnapshotResult> {
    const isGit = await this.isGitRepository();
    if (isGit) {
      return this.createGitSnapshot(description);
    }
    return this.createNonGitSnapshot(description, []);
  }

  async restoreLastSnapshot(): Promise<RestoreResult> {
    const target = this.snapshotStack.pop();
    if (!target) {
      return {
        restored: false,
        isGit: await this.isGitRepository(),
        restoredFiles: [],
        deletedFiles: [],
        message: 'No snapshot available to undo.',
      };
    }

    if (target.isGit) {
      const restoredFiles: string[] = [];
      const deletedFiles: string[] = [];

      await this.withTempIndex(async (_idx, env) => {
        await this.runGit(['add', '-A', '--', '.'], env);
        const statusOut = await this.runGit(
          ['diff-index', '--cached', '--name-status', target.ref],
          env,
        );

        for (const line of statusOut.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const parts = trimmed.split(/\t+/);
          const status = parts[0];
          const relPath = parts[parts.length - 1];
          if (!status || !relPath) continue;

          const absPath = path.resolve(this.workspaceDir, relPath);
          if (status.startsWith('A')) {
            // In current working tree, did not exist in snapshot -> remove
            await fsp.rm(absPath, { force: true, maxRetries: 5, retryDelay: 50 });
            deletedFiles.push(relPath);
          } else {
            // Modified/deleted/type-changed since snapshot -> restore blob from snapshot
            const { stdout } = await execFileAsync(
              'git',
              buildHardenedGitArgs(['show', `${target.ref}:${relPath}`], this.workspaceDir),
              {
                cwd: this.workspaceDir,
                env: buildHardenedGitEnv(process.env),
                encoding: 'buffer',
                maxBuffer: 20 * 1024 * 1024,
              },
            );
            await fsp.mkdir(path.dirname(absPath), { recursive: true });
            await fsp.writeFile(absPath, stdout);
            restoredFiles.push(relPath);
          }
        }
      });

      const changedCount = restoredFiles.length + deletedFiles.length;
      return {
        restored: true,
        snapshotId: target.id,
        isGit: true,
        restoredFiles,
        deletedFiles,
        message:
          changedCount > 0
            ? `Restored workspace to snapshot ${target.ref.slice(0, 7)} (${restoredFiles.length} restored, ${deletedFiles.length} removed).`
            : `Workspace already matched snapshot ${target.ref.slice(0, 7)}.`,
      };
    }

    // Non-git backup restore
    const snapshotDir = this.getBackupSnapshotDir(target.id);
    const manifestPath = path.join(snapshotDir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) {
      return {
        restored: false,
        snapshotId: target.id,
        isGit: false,
        restoredFiles: [],
        deletedFiles: [],
        message: `Backup manifest not found for snapshot ${target.id}.`,
      };
    }

    const manifest = JSON.parse(await fsp.readFile(manifestPath, 'utf8')) as NonGitManifest;
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];

    for (const entry of manifest.entries) {
      const absPath = path.resolve(this.workspaceDir, entry.relPath);
      if (!entry.existed) {
        if (fs.existsSync(absPath)) {
          await fsp.rm(absPath, { force: true, maxRetries: 5, retryDelay: 50 });
          deletedFiles.push(entry.relPath);
        }
      } else if (entry.backupFile) {
        const bakPath = path.join(snapshotDir, entry.backupFile);
        if (fs.existsSync(bakPath)) {
          await fsp.mkdir(path.dirname(absPath), { recursive: true });
          await fsp.copyFile(bakPath, absPath);
          restoredFiles.push(entry.relPath);
        }
      }
    }
    this.currentTurnBackup = undefined;

    return {
      restored: true,
      snapshotId: target.id,
      isGit: false,
      restoredFiles,
      deletedFiles,
      message: `Restored from file backup (${restoredFiles.length} restored, ${deletedFiles.length} removed).`,
    };
  }

  async diffSinceStart(): Promise<string> {
    const isGit = await this.isGitRepository();
    if (isGit) {
      const baseRef = this.initialSnapshotRef || ((await this.hasGitHead()) ? 'HEAD' : undefined);
      if (!baseRef) {
        return 'No commits or snapshots yet to diff against.';
      }
      const diffText = await this.withTempIndex(async (_idx, env) => {
        await this.runGit(['add', '-A', '--', '.'], env);
        return this.runGit(['diff', '--cached', baseRef], env);
      });
      return diffText.trim() || 'No changes to show since session start.';
    }

    if (this.initialNonGitOriginals.size === 0) {
      return 'Not a git repository and no file modifications recorded this session.';
    }

    const sections: string[] = [];
    for (const [relPath, orig] of this.initialNonGitOriginals.entries()) {
      const absPath = path.resolve(this.workspaceDir, relPath);
      const currentExists = fs.existsSync(absPath);
      const currentContent = currentExists ? await fsp.readFile(absPath, 'utf8') : undefined;
      if (!orig.existed && currentExists) {
        sections.push(`+++ ${relPath} (created)\n${currentContent ?? ''}`);
      } else if (orig.existed && !currentExists) {
        sections.push(`--- ${relPath} (deleted)`);
      } else if (orig.content !== currentContent) {
        sections.push(
          `--- a/${relPath}\n+++ b/${relPath}\n- ${orig.content?.split(/\r?\n/).length ?? 0} lines\n+ ${currentContent?.split(/\r?\n/).length ?? 0} lines`,
        );
      }
    }
    return sections.length > 0 ? sections.join('\n\n') : 'No changes to show since session start.';
  }
}
