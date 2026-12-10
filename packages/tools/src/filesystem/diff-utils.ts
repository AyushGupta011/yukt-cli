import { randomUUID } from 'crypto';
import * as fsp from 'fs/promises';
import * as path from 'path';

export async function atomicWriteFile(targetPath: string, content: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });
  const tmpPath = path.join(dir, `.yukt-tmp-${process.pid}-${randomUUID()}`);
  try {
    await fsp.writeFile(tmpPath, content, 'utf8');
    await fsp.rename(tmpPath, targetPath);
  } catch (err) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

type DiffOp = { type: 'equal' | 'del' | 'add'; line: string };

function splitLinesPreserve(text: string): string[] {
  if (text === '') return [];
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function computeLineOps(oldLines: string[], newLines: string[]): DiffOp[] {
  const m = oldLines.length;
  const n = newLines.length;

  // Trim common prefix and suffix to keep DP matrix tiny on large files
  let prefix = 0;
  while (prefix < m && prefix < n && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < m - prefix &&
    suffix < n - prefix &&
    oldLines[m - 1 - suffix] === newLines[n - 1 - suffix]
  ) {
    suffix++;
  }

  const midOld = oldLines.slice(prefix, m - suffix);
  const midNew = newLines.slice(prefix, n - suffix);
  const mm = midOld.length;
  const nn = midNew.length;

  const ops: DiffOp[] = [];
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'equal', line: oldLines[i]! });
  }

  // Fallback for very large changed regions so memory stays bounded
  if (mm * nn > 400_000) {
    for (const l of midOld) ops.push({ type: 'del', line: l });
    for (const l of midNew) ops.push({ type: 'add', line: l });
  } else {
    const dp = new Int32Array((mm + 1) * (nn + 1));
    const width = nn + 1;
    for (let i = mm - 1; i >= 0; i--) {
      for (let j = nn - 1; j >= 0; j--) {
        if (midOld[i] === midNew[j]) {
          dp[i * width + j] = dp[(i + 1) * width + (j + 1)]! + 1;
        } else {
          const down = dp[(i + 1) * width + j]!;
          const right = dp[i * width + (j + 1)]!;
          dp[i * width + j] = down >= right ? down : right;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < mm && j < nn) {
      if (midOld[i] === midNew[j]) {
        ops.push({ type: 'equal', line: midOld[i]! });
        i++;
        j++;
      } else if (dp[(i + 1) * width + j]! >= dp[i * width + (j + 1)]!) {
        ops.push({ type: 'del', line: midOld[i]! });
        i++;
      } else {
        ops.push({ type: 'add', line: midNew[j]! });
        j++;
      }
    }
    while (i < mm) {
      ops.push({ type: 'del', line: midOld[i]! });
      i++;
    }
    while (j < nn) {
      ops.push({ type: 'add', line: midNew[j]! });
      j++;
    }
  }

  for (let i = m - suffix; i < m; i++) {
    ops.push({ type: 'equal', line: oldLines[i]! });
  }
  return ops;
}

export function createUnifiedDiff(
  displayPath: string,
  before: string,
  after: string,
  isNewFile = false,
  contextLines = 3,
): string {
  const normPath = displayPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const oldLines = isNewFile ? [] : splitLinesPreserve(before);
  const newLines = splitLinesPreserve(after);
  const ops = computeLineOps(oldLines, newLines);

  const hasChanges = ops.some((o) => o.type !== 'equal');
  if (!hasChanges) {
    return `--- a/${normPath}\n+++ b/${normPath}\n(no changes)`;
  }

  // Track 1-based line numbers for each op
  const annotated: Array<{ op: DiffOp; oldLine: number; newLine: number }> = [];
  let oldLn = 1;
  let newLn = 1;
  for (const op of ops) {
    annotated.push({ op, oldLine: oldLn, newLine: newLn });
    if (op.type === 'equal') {
      oldLn++;
      newLn++;
    } else if (op.type === 'del') {
      oldLn++;
    } else {
      newLn++;
    }
  }

  // Find hunk ranges around changes
  const changeIndices: number[] = [];
  for (let idx = 0; idx < annotated.length; idx++) {
    if (annotated[idx]!.op.type !== 'equal') {
      changeIndices.push(idx);
    }
  }

  const hunks: Array<{ start: number; end: number }> = [];
  for (const cIdx of changeIndices) {
    const start = Math.max(0, cIdx - contextLines);
    const end = Math.min(annotated.length - 1, cIdx + contextLines);
    const prev = hunks[hunks.length - 1];
    if (prev && start <= prev.end + 1) {
      prev.end = end;
    } else {
      hunks.push({ start, end });
    }
  }

  const headerOld = isNewFile ? '--- /dev/null' : `--- a/${normPath}`;
  const headerNew = `+++ b/${normPath}`;
  const out: string[] = [headerOld, headerNew];

  for (const h of hunks) {
    const slice = annotated.slice(h.start, h.end + 1);
    const oldCount = slice.filter((x) => x.op.type !== 'add').length;
    const newCount = slice.filter((x) => x.op.type !== 'del').length;
    const first = slice[0]!;
    const oldStart = oldCount === 0 ? Math.max(0, first.oldLine - 1) : first.oldLine;
    const newStart = newCount === 0 ? Math.max(0, first.newLine - 1) : first.newLine;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const item of slice) {
      const prefixChar = item.op.type === 'equal' ? ' ' : item.op.type === 'del' ? '-' : '+';
      out.push(`${prefixChar}${item.op.line}`);
    }
  }

  return out.join('\n');
}
