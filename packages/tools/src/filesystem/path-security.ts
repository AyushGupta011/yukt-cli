import * as path from 'path';

export function isPathWithinWorkspace(filePath: string, workspace: string): boolean {
  const resolvedPath = path.resolve(workspace, filePath);
  return resolvedPath.startsWith(path.resolve(workspace));
}

export function resolveSafePath(filePath: string, workspace: string): string {
  const resolvedPath = path.resolve(workspace, filePath);
  if (!resolvedPath.startsWith(path.resolve(workspace))) {
    throw new Error('Path traversal attempt detected');
  }
  return resolvedPath;
}

export function isSensitiveFile(filePath: string): boolean {
  const sensitivePatterns = [
    /\.env/,
    /\.pem$/,
    /id_rsa/,
    /credentials/,
    /secrets/
  ];
  return sensitivePatterns.some(p => p.test(filePath));
}

export function isIgnoredPath(filePath: string): boolean {
  const ignoredPatterns = [
    /node_modules/,
    /\.git/,
    /dist/,
    /build/,
    /\.next/
  ];
  return ignoredPatterns.some(p => p.test(filePath));
}
