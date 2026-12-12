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
  realpathSync: (p) =>
    typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p),
  readlinkSync: (p) => fs.readlinkSync(p),
};

const SENSITIVE_BASENAME_PATTERNS: RegExp[] = [
  /^\.env($|\.)/i,
  /\.(pem|key|p12|pfx|jks|keystore)$/i,
  /\.tfstate(?:\..*)?$/i,
  /\.tfvars(?:\..*)?$/i,
  /\.kdbx$/i,
  /\.secret$/i,
  /^secrets\..+$/i,
  /^\.vault.*$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa).*$/i,
  /^credentials\.json$/i,
  /^service-account.*\.json$/i,
  /^\.?(npmrc|netrc|git-credentials|pypirc)$/i,
];

const SENSITIVE_DIR_SEGMENTS = new Set([
  '.git',
  '.ssh',
  '.yukt',
  '.aws',
  '.gnupg',
  '.kube',
]);

const SENSITIVE_SUBPATH_PATTERNS: RegExp[] = [
  /(?:^|\/)\.docker\/config\.json$/i,
  /(?:^|\/)\.kube\/config$/i,
  /(?:^|\/)gh\/hosts\.yml$/i,
];

export const SENSITIVE_FILE_POLICY = {
  basenames: [
    '.env',
    '.env.*',
    '.npmrc',
    '.netrc',
    '.git-credentials',
    '.pypirc',
    '.vault*',
    'credentials.json',
    'service-account*.json',
    'secrets.*',
    'id_rsa*',
    'id_ed25519*',
    'id_ecdsa*',
    'id_dsa*',
  ],
  extensions: [
    '*.pem',
    '*.key',
    '*.pfx',
    '*.p12',
    '*.jks',
    '*.keystore',
    '*.tfstate',
    '*.tfvars',
    '*.kdbx',
    '*.secret',
  ],
  subpaths: ['.docker/config.json', '.kube/config', 'gh/hosts.yml'],
  directories: ['.git/**', '.aws/**', '.ssh/**', '.yukt/**', '.gnupg/**', '.kube/**'],
} as const;

export const SENSITIVE_GLOB_IGNORES: readonly string[] = [
  '**/node_modules/**',
  '**/.git/**',
  '**/.env',
  '**/.env.*',
  '**/.npmrc',
  '**/.netrc',
  '**/.git-credentials',
  '**/.pypirc',
  '**/.vault*',
  '**/.docker/config.json',
  '**/.kube/**',
  '**/.ssh/**',
  '**/.aws/**',
  '**/.yukt/**',
  '**/.gnupg/**',
  '**/*.pem',
  '**/*.key',
  '**/*.pfx',
  '**/*.p12',
  '**/*.jks',
  '**/*.keystore',
  '**/*.tfstate',
  '**/*.tfstate.*',
  '**/*.tfvars',
  '**/*.tfvars.*',
  '**/*.kdbx',
  '**/*.secret',
  '**/secrets.*',
  '**/id_rsa*',
  '**/id_ed25519*',
  '**/id_ecdsa*',
  '**/id_dsa*',
  '**/credentials.json',
  '**/service-account*.json',
  '**/gh/hosts.yml',
];

const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function stripExtendedPrefix(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) {
    return '\\\\' + p.slice(8);
  }
  if (p.startsWith('\\\\?\\')) {
    return p.slice(4);
  }
  return p;
}

export function hasUnsafeWindowsSyntax(rawPath: string): string | undefined {
  const cleaned = stripExtendedPrefix(rawPath);

  // Alternate Data Streams (any ':' after optional drive letter prefix C:)
  const withoutDrive = /^[a-zA-Z]:/.test(cleaned) ? cleaned.slice(2) : cleaned;
  if (withoutDrive.includes(':')) {
    return 'Alternate data stream or colon in path segment is not allowed';
  }

  // Split segments on both / and \
  const parts = cleaned.split(/[\\/]+/);
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i] ?? '';
    if (!seg || seg === '.' || seg === '..') continue;
    // Skip drive root like "C:" and UNC server/share prefix parts
    if (i === 0 && /^[a-zA-Z]:$/.test(seg)) continue;
    if (cleaned.startsWith('\\\\') && i <= 1) continue;

    if (/[. ]$/.test(seg)) {
      return `Trailing dot or space in path segment "${seg}" is not allowed`;
    }

    const baseWithoutExt = seg.split('.')[0] ?? seg;
    if (WINDOWS_RESERVED_DEVICE_RE.test(baseWithoutExt)) {
      return `Reserved Windows device name "${seg}" is not allowed`;
    }
  }

  return undefined;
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

function resolveWithWorkspace(workspace: string, filePath: string): {
  resolvedWorkspace: string;
  resolvedTarget: string;
} {
  const cleanWorkspace = stripExtendedPrefix(workspace);
  const cleanFile = stripExtendedPrefix(filePath);
  const resolvedWorkspace = path.resolve(cleanWorkspace);
  const resolvedTarget = path.resolve(resolvedWorkspace, cleanFile);
  return { resolvedWorkspace, resolvedTarget };
}

/**
 * Resolves the deepest existing ancestor of `targetPath` using realpath/readlink
 * (handling non-existent files, 8.3 short names, and dangling symlinks) and re-attaches
 * remaining tail segments.
 */
export function canonicalizePath(
  targetPath: string,
  fsOps: PathFsOps = DEFAULT_FS_OPS,
  depth = 0,
): string {
  if (depth > 32) {
    throw new Error('Too many levels of symbolic links');
  }

  let current = path.resolve(stripExtendedPrefix(targetPath));
  const tail: string[] = [];

  while (true) {
    try {
      const stat = fsOps.lstatSync(current);
      try {
        const real = stripExtendedPrefix(fsOps.realpathSync(current));
        return tail.length > 0 ? path.join(real, ...tail.reverse()) : real;
      } catch (err) {
        if (stat.isSymbolicLink()) {
          const linkTarget = fsOps.readlinkSync(current);
          const resolvedLink = path.resolve(path.dirname(current), stripExtendedPrefix(linkTarget));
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
  if (hasUnsafeWindowsSyntax(filePath)) {
    return false;
  }

  const { resolvedWorkspace, resolvedTarget } = resolveWithWorkspace(workspace, filePath);
  const cleanWorkspace = stripExtendedPrefix(resolvedWorkspace);
  const cleanTarget = stripExtendedPrefix(resolvedTarget);
  // Avoid network SMB probes on UNC shares when workspace itself is not on that share
  if (cleanTarget.startsWith('\\\\') && !isRelativeInside(cleanWorkspace, cleanTarget)) {
    return false;
  }

  try {
    const canonicalWorkspace = canonicalizePath(resolvedWorkspace, fsOps);
    const canonicalTarget = canonicalizePath(resolvedTarget, fsOps);
    return isRelativeInside(canonicalWorkspace, canonicalTarget);
  } catch {
    return false;
  }
}

function stripAdsAndTrailing(segment: string, isDriveRoot = false): string {
  if (isDriveRoot && /^[a-zA-Z]:$/.test(segment)) {
    return segment;
  }
  const withoutAds = segment.includes(':') ? (segment.split(':')[0] ?? segment) : segment;
  return withoutAds.replace(/[. ]+$/, '');
}

export function isSensitiveFile(filePath: string): boolean {
  if (!filePath) return false;
  const normalized = stripExtendedPrefix(filePath).replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  const rawBasename = segments[segments.length - 1] ?? '';
  const basename = stripAdsAndTrailing(rawBasename, segments.length === 1);

  if (SENSITIVE_BASENAME_PATTERNS.some((pattern) => pattern.test(basename))) {
    return true;
  }

  for (let i = 0; i < segments.length; i++) {
    const cleanSeg = stripAdsAndTrailing(segments[i]!, i === 0).toLowerCase();
    if (SENSITIVE_DIR_SEGMENTS.has(cleanSeg)) {
      return true;
    }
  }

  const cleanedSegments = segments.map((seg, i) => stripAdsAndTrailing(seg, i === 0));
  const cleanedPath = cleanedSegments.join('/');
  if (SENSITIVE_SUBPATH_PATTERNS.some((pattern) => pattern.test(cleanedPath))) {
    return true;
  }

  const homeDir = os.homedir();
  if (homeDir) {
    const candidateInput = normalized.startsWith('/') ? `/${cleanedPath}` : cleanedPath;
    const resolvedCandidate = path.resolve(candidateInput || stripExtendedPrefix(filePath));
    for (const dirName of SENSITIVE_DIR_SEGMENTS) {
      if (isRelativeInside(path.join(homeDir, dirName), resolvedCandidate)) {
        return true;
      }
    }
    for (const relHome of [
      '.npmrc',
      '.netrc',
      '.git-credentials',
      '.pypirc',
      path.join('.docker', 'config.json'),
      path.join('.config', 'gh', 'hosts.yml'),
    ]) {
      if (
        normalizeForCompare(resolvedCandidate) ===
        normalizeForCompare(path.join(homeDir, relHome))
      ) {
        return true;
      }
    }
  }

  return false;
}

export interface ResolveSafePathOptions {
  allowSensitive?: boolean;
  forWrite?: boolean;
  fsOps?: PathFsOps;
}

const WRITE_PROTECTED_DIR_SEGMENTS = new Set(['.git', '.yukt']);

function expandLeadingTilde(p: string): string {
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) {
    const home = os.homedir();
    if (home) {
      return p === '~' ? home : path.join(home, p.slice(2));
    }
  }
  return p;
}

function cleanPosixForPolicyCheck(filePath: string): string {
  const expanded = expandLeadingTilde(stripExtendedPrefix(filePath));
  const parts = expanded.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts
    .map((seg, i) => stripAdsAndTrailing(seg, i === 0))
    .join('/');
}

/**
 * Returns true if writing/editing `filePath` targets `.git/**`, `.yukt/**`, or `~/.yukt/**`.
 */
export function isSelfModificationDeniedWritePath(
  filePath: string,
  _workspaceDir?: string,
): boolean {
  if (!filePath) return false;
  const expanded = expandLeadingTilde(stripExtendedPrefix(filePath));
  const parts = expanded.replace(/\\/g, '/').split('/').filter(Boolean);
  for (let i = 0; i < parts.length; i++) {
    const cleanSeg = stripAdsAndTrailing(parts[i]!, i === 0).toLowerCase();
    if (WRITE_PROTECTED_DIR_SEGMENTS.has(cleanSeg)) {
      return true;
    }
  }

  const homeDir = os.homedir();
  if (homeDir) {
    const cleanCandidate = cleanPosixForPolicyCheck(filePath);
    const resolvedCandidate = path.resolve(
      expanded.startsWith('/') ? `/${cleanCandidate}` : cleanCandidate || expanded,
    );
    if (isRelativeInside(path.join(homeDir, '.yukt'), resolvedCandidate)) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if writing to `filePath` modifies configuration or executable scripts
 * (`package.json`, `.husky/**`, `.github/workflows/**`, `.vscode/**`, `Makefile`, `*.sh`, `*.ps1`, `*.bat`)
 * that can execute code later.
 */
export function isCodeExecutionRiskWritePath(filePath: string): boolean {
  if (!filePath) return false;
  const cleanPosix = cleanPosixForPolicyCheck(filePath).toLowerCase();
  if (!cleanPosix) return false;
  const segments = cleanPosix.split('/').filter(Boolean);
  const basename = segments[segments.length - 1] ?? '';

  if (basename === 'package.json' || basename === 'makefile') {
    return true;
  }
  if (/\.(?:sh|ps1|bat)$/.test(basename)) {
    return true;
  }
  if (segments.includes('.husky') || segments.includes('.vscode')) {
    return true;
  }
  for (let i = 0; i + 1 < segments.length; i++) {
    if (segments[i] === '.github' && segments[i + 1] === 'workflows') {
      return true;
    }
  }
  return false;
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

  const winIssue = hasUnsafeWindowsSyntax(filePath);
  if (winIssue) {
    throw new Error(`Invalid path: ${winIssue}`);
  }

  const { resolvedWorkspace, resolvedTarget } = resolveWithWorkspace(workspace, filePath);
  const canonicalWorkspace = canonicalizePath(resolvedWorkspace, fsOps);
  const canonicalTarget = canonicalizePath(resolvedTarget, fsOps);

  if (!isRelativeInside(canonicalWorkspace, canonicalTarget)) {
    throw new Error('Path traversal attempt detected: path escapes workspace');
  }

  if (
    options.forWrite &&
    (isSelfModificationDeniedWritePath(filePath, workspace) ||
      isSelfModificationDeniedWritePath(canonicalTarget, workspace))
  ) {
    throw new Error(
      `Access denied: writing to "${filePath}" is blocked by self-modification guard`,
    );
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
