import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { ToolResult } from '@yukt/shared';

const execFileAsync = promisify(execFile);

export interface DockerSandboxOptions {
  command: string;
  workspaceDir: string;
  image?: string;
  memoryLimit?: string;
  cpuLimit?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  checkAvailableFn?: () => Promise<boolean>;
  spawnFn?: typeof spawn;
}

export const DEFAULT_SANDBOX_IMAGE = 'node:20-alpine';

export async function defaultCheckDockerAvailable(): Promise<boolean> {
  try {
    await execFileAsync('docker', ['info'], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

export function resolveNonRootContainerUser(): string {
  if (typeof process.getuid === 'function' && typeof process.getgid === 'function') {
    const uid = process.getuid();
    const gid = process.getgid();
    if (uid > 0) {
      return `${uid}:${gid}`;
    }
  }
  return '65534:65534';
}

export function buildDockerSandboxArgs(options: {
  command: string;
  workspaceDir: string;
  image?: string;
  memoryLimit?: string;
  cpuLimit?: string;
}): string[] {
  const image = options.image || process.env.YUKT_SANDBOX_IMAGE || DEFAULT_SANDBOX_IMAGE;
  const memoryLimit = options.memoryLimit || '512m';
  const cpuLimit = options.cpuLimit || '1';
  const userSpec = resolveNonRootContainerUser();

  return [
    'run',
    '--rm',
    '--network=none',
    `--memory=${memoryLimit}`,
    `--cpus=${cpuLimit}`,
    '--pids-limit=128',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--user',
    userSpec,
    '-v',
    `${options.workspaceDir}:/workspace:rw`,
    '-w',
    '/workspace',
    image,
    'sh',
    '-c',
    options.command,
  ];
}

export async function executeInDockerSandbox(options: DockerSandboxOptions): Promise<ToolResult> {
  const startTime = Date.now();
  const checkDocker = options.checkAvailableFn ?? defaultCheckDockerAvailable;
  const available = await checkDocker();

  if (!available) {
    return {
      success: false,
      output: '',
      error:
        'Docker sandbox requested (--sandbox), but Docker is unavailable or not running. Refusing to execute command unsandboxed.',
      durationMs: Date.now() - startTime,
    };
  }

  const dockerArgs = buildDockerSandboxArgs({
    command: options.command,
    workspaceDir: options.workspaceDir,
    image: options.image,
    memoryLimit: options.memoryLimit,
    cpuLimit: options.cpuLimit,
  });

  const spawnImpl = options.spawnFn ?? spawn;

  return new Promise<ToolResult>((resolve) => {
    const proc = spawnImpl('docker', dockerArgs, {
      cwd: options.workspaceDir,
      signal: options.signal,
    });

    let stdout = '';
    let stderr = '';

    const timeoutId = setTimeout(() => {
      proc.kill();
      resolve({
        success: false,
        output: stdout,
        error: `Sandboxed command timed out after ${options.timeoutMs}ms.`,
        durationMs: Date.now() - startTime,
      });
    }, options.timeoutMs);

    proc.stdout?.on('data', (d: Buffer | string) => {
      stdout += d.toString();
    });
    proc.stderr?.on('data', (d: Buffer | string) => {
      stderr += d.toString();
    });

    proc.on('close', (code) => {
      clearTimeout(timeoutId);
      const combinedOutput =
        stdout && stderr
          ? `${stdout.endsWith('\n') ? stdout : `${stdout}\n`}${stderr}`
          : stdout || stderr;
      resolve({
        success: code === 0,
        output: combinedOutput,
        error: code !== 0 ? `Sandboxed command exited with code ${code}` : undefined,
        durationMs: Date.now() - startTime,
        metadata: { exitCode: code, sandboxed: true },
      });
    });

    proc.on('error', (err) => {
      clearTimeout(timeoutId);
      resolve({
        success: false,
        output: '',
        error: `Docker sandbox failed: ${err.message}`,
        durationMs: Date.now() - startTime,
      });
    });
  });
}
