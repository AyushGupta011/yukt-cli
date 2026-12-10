import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  GitIgnoreFilter,
  RelevanceRanker,
  RepositoryScanner,
} from './index.js';

describe('@yukt/context regex and .gitignore fixes (MED-05)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-context-'));
    tempDirs.push(dir);
    return dir;
  }

  it('parses CRLF/LF .gitignore, handles Windows paths, and evaluates !negation in rule order', async () => {
    const ws = makeTempDir();
    await fsp.mkdir(path.join(ws, 'logs'), { recursive: true });
    await fsp.mkdir(path.join(ws, 'build', 'keep'), { recursive: true });
    await fsp.writeFile(
      path.join(ws, '.gitignore'),
      '# comment line\r\n*.log\r\n!important.log\r\nbuild/**\r\n!build/keep/**\r\n!build/keep\r\nroot-only.txt\r\n',
      'utf8',
    );

    const filter = new GitIgnoreFilter(ws);
    await filter.load();

    // Windows-style backslashes must work identically to forward slashes
    expect(filter.isIgnored(path.join(ws, 'logs', 'app.log'))).toBe(true);
    expect(filter.isIgnored(`${ws}\\logs\\app.log`)).toBe(true);

    // Negation re-includes !important.log
    expect(filter.isIgnored(path.join(ws, 'logs', 'important.log'))).toBe(false);
    expect(filter.isIgnored(`${ws}\\logs\\important.log`)).toBe(false);

    // Directory negation re-includes !build/keep/**
    expect(filter.isIgnored(path.join(ws, 'build', 'bundle.js'))).toBe(true);
    expect(filter.isIgnored(path.join(ws, 'build', 'keep', 'public.js'))).toBe(false);
    expect(filter.isIgnored(path.join(ws, 'root-only.txt'))).toBe(true);
  });

  it('detects test files (.test., .spec., _test., test_) in RepositoryScanner and tokenizes queries on whitespace in RelevanceRanker', async () => {
    const ws = makeTempDir();
    await fsp.mkdir(path.join(ws, 'src'), { recursive: true });
    await fsp.writeFile(path.join(ws, 'src', 'auth.ts'), 'export const x = 1;', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'auth.test.ts'), 'test()', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'router.spec.ts'), 'test()', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'handler_test.go'), 'func Test()', 'utf8');
    await fsp.writeFile(path.join(ws, 'src', 'test_utils.py'), 'def test_a(): pass', 'utf8');

    const scanner = new RepositoryScanner(ws);
    const scanned = await scanner.scan();

    const byRel = new Map(scanned.map((f) => [f.relativePath.replace(/\\/g, '/'), f]));
    expect(byRel.get('src/auth.ts')?.isTest).toBe(false);
    expect(byRel.get('src/auth.test.ts')?.isTest).toBe(true);
    expect(byRel.get('src/router.spec.ts')?.isTest).toBe(true);
    expect(byRel.get('src/handler_test.go')?.isTest).toBe(true);
    expect(byRel.get('src/test_utils.py')?.isTest).toBe(true);

    const ranker = new RelevanceRanker();
    const ranked = ranker.rank(scanned, 'auth   router');
    const paths = ranked.map((r) => r.path.replace(/\\/g, '/'));
    expect(paths.some((p) => p.endsWith('src/auth.ts'))).toBe(true);
    expect(paths.some((p) => p.endsWith('src/router.spec.ts'))).toBe(true);
  });
});
