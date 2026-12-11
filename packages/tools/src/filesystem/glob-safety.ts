export const MAX_GLOB_PATTERN_LENGTH = 512;
export const MAX_GLOB_BRACE_DEPTH = 3;
export const MAX_GLOB_BRACE_GROUPS = 8;

/**
 * Validates that a model- or user-supplied glob pattern cannot trigger
 * brace-expansion exponential blowup or excessive recursion.
 */
export function assertSafeGlobPattern(pattern: string): string {
  if (typeof pattern !== 'string' || pattern.length === 0) {
    throw new Error('Glob pattern must be a non-empty string.');
  }
  if (pattern.includes('\0')) {
    throw new Error('Glob pattern must not contain null bytes.');
  }
  if (pattern.length > MAX_GLOB_PATTERN_LENGTH) {
    throw new Error(
      `Glob pattern length ${pattern.length} exceeds maximum allowed length of ${MAX_GLOB_PATTERN_LENGTH}.`,
    );
  }

  let depth = 0;
  let maxDepth = 0;
  let groups = 0;
  let escaped = false;

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '{') {
      depth++;
      groups++;
      if (depth > maxDepth) maxDepth = depth;
      if (maxDepth > MAX_GLOB_BRACE_DEPTH) {
        throw new Error(
          `Glob pattern brace nesting depth exceeds maximum allowed depth of ${MAX_GLOB_BRACE_DEPTH}.`,
        );
      }
      if (groups > MAX_GLOB_BRACE_GROUPS) {
        throw new Error(
          `Glob pattern brace group count exceeds maximum allowed count of ${MAX_GLOB_BRACE_GROUPS}.`,
        );
      }
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1);
    }
  }

  return pattern;
}
