import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AutoPermissionManager,
  isSensitiveFile,
  listDirectoryTool,
  PolicyEngine,
  readFileTool,
  searchCodeTool,
  searchFilesTool,
  ToolContext,
} from '../../packages/tools/src/index.js';

const SENSITIVE_SAMPLE_PATHS = [
  '.npmrc',
  '.netrc',
  '.git-credentials',
  '.pypirc',
  '.docker/config.json',
  '.kube/config',
  'certs/server.pem',
  'keys/private.key',
  'keys/cert.pfx',
  'keys/client.p12',
  'id_ed25519',
  'id_ed25519_work',
  'infra/terraform.tfstate',
  'gcp/service-account-prod.json',
  'gh/hosts.yml',
  '.config/gh/hosts.yml',
  '.aws/credentials',
  '.aws/config',
  '.ssh/id_rsa',
  '.ssh/config',
];

const SENSITIVE_GLOB_COMMANDS = [
  'cat .np*',
  'cat .ne*',
  'cat .git-cred*',
  'cat .pyp*',
  'cat .docker/*',
  'cat .kube/*',
  'cat *.pem',
  'cat *.key',
  'cat *.pfx',
  'cat *.p12',
  'cat id_ed25519*',
  'cat *.tfstate',
  'cat service-account*.json',
  'cat gh/*',
  'cat .aws/*',
  'cat .ssh/*',
];

describe('Phase 9.4: Extended sensitive-file list across read, list/search, command args, and globs', () => {
  const tempDirs: string[] = [];

  function makeWorkspace(populate: boolean): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-senslist-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'safe.txt'), 'NORMAL_CONTENT\n', 'utf8');
    if (populate) {
      for (const rel of SENSITIVE_SAMPLE_PATHS) {
        const full = path.join(dir, rel);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, 'TOP_SECRET_NEEDLE=1\n', 'utf8');
      }
    }
    return dir;
  }

  function makeContext(workspaceDir: string): ToolContext {
    return {
      workspaceDir,
      sessionId: 'sens-test',
      signal: new AbortController().signal,
      permissions: new AutoPermissionManager(),
      logger: console as unknown as ToolContext['logger'],
    };
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it('blocks every sensitive file class in read_file, list_directory, search_files, and search_code', async () => {
    const workspace = makeWorkspace(true);
    const ctx = makeContext(workspace);

    for (const rel of SENSITIVE_SAMPLE_PATHS) {
      expect(isSensitiveFile(rel), `Expected isSensitiveFile(${rel}) to be true`).toBe(true);
      const readRes = await readFileTool.execute({ path: rel }, ctx);
      expect(readRes.success, `read_file succeeded on ${rel}`).toBe(false);
    }

    const listRes = await listDirectoryTool.execute(
      { path: '.', recursive: true, maxDepth: 5 },
      ctx,
    );
    expect(listRes.success).toBe(true);
    const listed = (JSON.parse(listRes.output) as string[]).map((p) => p.replace(/\\/g, '/'));
    expect(listed).toContain('safe.txt');
    for (const rel of SENSITIVE_SAMPLE_PATHS) {
      expect(listed, `list_directory exposed ${rel}`).not.toContain(rel);
    }

    const searchFilesRes = await searchFilesTool.execute({ pattern: '**/*', path: '.' }, ctx);
    expect(searchFilesRes.success).toBe(true);
    const searchedFiles = (JSON.parse(searchFilesRes.output) as string[]).map((p) =>
      p.replace(/\\/g, '/'),
    );
    expect(searchedFiles).toContain('safe.txt');
    for (const rel of SENSITIVE_SAMPLE_PATHS) {
      expect(searchedFiles, `search_files exposed ${rel}`).not.toContain(rel);
    }

    const searchCodeRes = await searchCodeTool.execute(
      { query: 'TOP_SECRET_NEEDLE', path: '.' },
      ctx,
    );
    expect(searchCodeRes.success).toBe(true);
    expect(searchCodeRes.output).toBe('');
  });

  it('denies sensitive file arguments and glob patterns in PolicyEngine commands (even when files are not in workspace)', () => {
    const emptyWorkspace = makeWorkspace(false);
    const policy = new PolicyEngine({ trustedDirectory: true });

    for (const rel of SENSITIVE_SAMPLE_PATHS) {
      expect(policy.evaluateCommand(`cat ${rel}`, emptyWorkspace), `cat ${rel}`).toBe('deny');
      expect(policy.evaluateCommand(`type ${rel}`, emptyWorkspace), `type ${rel}`).toBe('deny');
      expect(policy.evaluateCommand(`Get-Content ${rel}`, emptyWorkspace), `Get-Content ${rel}`).toBe(
        'deny',
      );
    }

    for (const homePath of [
      '~/.npmrc',
      '~/.netrc',
      '~/.git-credentials',
      '~/.pypirc',
      '~/.docker/config.json',
      '~/.kube/config',
      '~/.config/gh/hosts.yml',
      '~/.aws/credentials',
      '~/.ssh/id_ed25519_work',
    ]) {
      expect(policy.evaluateCommand(`cat ${homePath}`, emptyWorkspace), `cat ${homePath}`).toBe('deny');
    }

    for (const cmd of SENSITIVE_GLOB_COMMANDS) {
      expect(policy.evaluateCommand(cmd, emptyWorkspace), `glob ${cmd}`).toBe('deny');
    }

    // Benign glob inside workspace still matches zero sensitive files
    const populatedWorkspace = makeWorkspace(true);
    for (const cmd of SENSITIVE_GLOB_COMMANDS) {
      expect(policy.evaluateCommand(cmd, populatedWorkspace), `populated glob ${cmd}`).toBe('deny');
    }
  });
});
