import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface PathFsOps {
  lstatSync: (p: string) => { isSymbolicLink: () => boolean };
  realpathSync: (p: string) => string;
  readlinkSync: (p: string) => string;
}

const DEFAULT_FS_OPS: PathFsOps = {
  lstatSync: (p) => fs.lstatSync(p),
  realpathSync: (p) => fs.realpathSync(p),
  readlinkSync: (p) => fs.readlinkSync(p),
};

const SENSITIVE_BASENAME_PATTERNS: RegExp[] = [
  /^\.env($|\.)/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /^id_(rsa|ed25519|ecdsa|dsa)(\..*)?$/i,
  /^credentials\.json$/i,
  /^\.?(npmrc|netrc|git-credentials|pypirc)$/i,
];

const SENSITIVE_DIR_SEGMENTS = new Set([
  '.ssh',
  '.yukt',
  '.aws',
  '.gnupg',
  '.kube',
]);

function stripExtendedPrefix(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) {
    return '\\\\' + p.slice(8);
  }
  if (p.startsWith('\\\\?\\')) {
    return p.slice(4);
  }
  return p;
}

function normalizeForCompare(p: string): string {
  let normalized = path.normalize(stripExtendedPrefix(p));
  if (process.platform === 'win32') {
    normalized = normalized.toLowerCase();
  }
  const parsed = path.parse(normalized);
  if (normalized.length > parsed.root.length && normalized.endsWith(path.sep)) {
    normalized = normalized.slice(0, -1);
  }
  return normalized;
}

/**
 * Resolves the deepest existing ancestor of `targetPath` using realpath/readlink
 * (handling non-existent files and dangling symlinks) and re-attaches remaining tail segments.
 */
export function canonicalizePath(
  targetPath: string,
  fsOps: PathFsOps = DEFAULT_FS_OPS,
  depth = 0,
): string {
  if (depth > 32) {
    throw new Error('Too many levels of symbolic links');
  }

  let current = path.resolve(targetPath);
  const tail: string[] = [];

  while (true) {
    try {
      const stat = fsOps.lstatSync(current);
      try {
        const real = fsOps.realpathSync(current);
        return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
      } catch (err) {
        if (stat.isSymbolicLink()) {
          const linkTarget = fsOps.readlinkSync(current);
          const resolvedLink = path.resolve(path.dirname(current), linkTarget);
          const realTarget = canonicalizePath(resolvedLink, fsOps, depth + 1);
          return tail.length > 0 ? path.join(realTarget, ...tail.reverse()) : realTarget;
        }
        throw err;
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code && code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        return tail.length > 0 ? path.join(current, ...tail.reverse()) : current;
      }
      tail.push(path.basename(current));
      current = parent;
    }
  }
}

function isRelativeInside(baseDir: string, candidatePath: string): boolean {
  const normBase = normalizeForCompare(baseDir);
  const normCandidate = normalizeForCompare(candidatePath);
  const rel = path.relative(normBase, normCandidate);
  return (
    rel === '' ||
    (rel !== '..' &&
      !rel.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(rel) &&
      !path.win32.isAbsolute(rel))
  );
}

export function isPathWithinWorkspace(
  filePath: string,
  workspace: string,
  fsOps: PathFsOps = DEFAULT_FS_OPS,
): boolean {
  if (!filePath || filePath.includes('\0') || workspace.includes('\0')) {
    return false;
  }

  const canonicalWorkspace = canonicalizePath(path.resolve(workspace), fsOps);
  const resolvedTarget = path.resolve(workspace, filePath);
  const canonicalTarget = canonicalizePath(resolvedTarget, fsOps);

  return isRelativeInside(canonicalWorkspace, canonicalTarget);
}

export function isSensitiveFile(filePath: string): boolean {
  if (!filePath) return false;
  const normalized = stripExtendedPrefix(filePath).replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const basename = segments[segments.length - 1] ?? '';

  if (SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(basename))) {
    return true;
  }

  for (const seg of segments) {
    if (SENSITIVE_DIR_SEGMENTS.has(seg.toLowerCase())) {
      return true;
    }
  }

  const homeDir = os.homedir();
  if (homeDir) {
    const resolvedCandidate = path.resolve(filePath);
    for (const dirName of SENSITIVE_DIR_SEGMENTS) {
      if (isRelativeInside(path.join(homeDir, dirName), resolvedCandidate)) {
        return true;
      }
    }
    for (const fileName of ['.npmrc', '.netrc', '.git-credentials']) {
      if (
        normalizeForCompare(resolvedCandidate) ===
        normalizeForCompare(path.join(homeDir, fileName))
      ) {
        return true;
      }
    }
  }

  return false;
}

export interface ResolveSafePathOptions {
  allowSensitive?: boolean;
  fsOps?: PathFsOps;
}

export function resolveSafePath(
  filePath: string,
  workspace: string,
  options: ResolveSafePathOptions = {},
): string {
  const fsOps = options.fsOps ?? DEFAULT_FS_OPS;

  if (!filePath || filePath.includes('\0')) {
    throw new Error('Invalid path: empty or null byte detected');
  }

  const canonicalWorkspace = canonicalizePath(path.resolve(workspace), fsOps);
  const resolvedTarget = path.resolve(workspace, filePath);
  const canonicalTarget = canonicalizePath(resolvedTarget, fsOps);

  if (!isRelativeInside(canonicalWorkspace, canonicalTarget)) {
    throw new Error('Path traversal attempt detected: path escapes workspace');
  }

  if (!options.allowSensitive && (isSensitiveFile(filePath) || isSensitiveFile(canonicalTarget))) {
    throw new Error(`Access denied: sensitive file "${filePath}" is protected by policy`);
  }

  return canonicalTarget;
}

export function isIgnoredPath(filePath: string): boolean {
  const ignoredPatterns = [
    /(?:^|[\\/])node_modules(?:[\\/]|$)/,
    /(?:^|[\\/])\.git(?:[\\/]|$)/,
    /(?:^|[\\/])dist(?:[\\/]|$)/,
    /(?:^|[\\/])build(?:[\\/]|$)/,
    /(?:^|[\\/])\.next(?:[\\/]|$)/,
  ];
  return ignoredPatterns.some((p) => p.test(filePath));
}
