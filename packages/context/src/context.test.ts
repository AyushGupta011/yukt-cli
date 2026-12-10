import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ContextBuilder,
  GitIgnoreFilter,
  RelevanceRanker,
  RepositoryScanner,
  compactMessages,
  countMessagesTokens,
  countTokens,
  groupTurnsPairSafe,
} from './index.js';
import type { Message } from '@yukt/shared';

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

describe('@yukt/context token counting & pair-safe compaction (HIGH-04)', () => {
  it('counts tokens accurately using js-tiktoken rather than words * 1.3', () => {
    const denseCode = 'const x=JSON.stringify({alpha:123,beta:"supercalifragilistic",gamma:[1,2,3,4]});';
    const tokens = countTokens(denseCode, 'gpt-4o');
    // Dense JSON/code is only 2 whitespace-delimited "words" (~3 under naive words*1.3),
    // but js-tiktoken counts ~20+ BPE tokens.
    expect(tokens).toBeGreaterThan(10);
    expect(countTokens('')).toBe(0);

    const msgs: Message[] = [
      { role: 'user', content: 'Hello world' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'index.ts' } }],
      },
      { role: 'tool', toolCallId: 'tc1', content: 'export const ok = true;' },
    ];
    expect(countMessagesTokens(msgs)).toBeGreaterThan(20);
  });

  it('keeps system prompt separated from history in ContextBuilder and avoids duplicate tool results', () => {
    const cb = new ContextBuilder(500);
    cb.addSystemPrompt('You are a coding assistant.');
    cb.setSummary('Earlier we fixed bug A.');
    const prompt = cb.build();
    expect(prompt).toContain('You are a coding assistant.');
    expect(prompt).toContain('Earlier we fixed bug A.');
    expect(cb.getTokenCount()).toBe(countTokens(prompt));
  });

  it('groups assistant toolCalls with their tool results so compaction NEVER splits tool_call/tool_result pairs', async () => {
    const hugeOut = 'LINE_DATA '.repeat(120);
    const messages: Message[] = [
      { role: 'user', content: 'Inspect files' },
      {
        role: 'assistant',
        content: 'Calling read_file 1',
        toolCalls: [{ id: 'call_1', name: 'read_file', arguments: { path: 'a.ts' } }],
      },
      { role: 'tool', toolCallId: 'call_1', content: hugeOut },
      { role: 'assistant', content: 'Read a.ts cleanly.' },
      { role: 'user', content: 'Now check b.ts and c.ts' },
      {
        role: 'assistant',
        content: 'Calling 2 tools',
        toolCalls: [
          { id: 'call_2', name: 'read_file', arguments: { path: 'b.ts' } },
          { id: 'call_3', name: 'read_file', arguments: { path: 'c.ts' } },
        ],
      },
      { role: 'tool', toolCallId: 'call_2', content: 'b contents' },
      { role: 'tool', toolCallId: 'call_3', content: 'c contents' },
    ];

    const groups = groupTurnsPairSafe(messages);
    // Group with call_2 + call_3 must contain assistant + both tool results (3 messages)
    const multiToolGroup = groups.find((g) => g.some((m) => m.toolCallId === 'call_2'));
    expect(multiToolGroup).toHaveLength(3);

    // Stage 1: clearing old tool outputs drops hugeOut below threshold cleanly without losing pairing
    const stage1 = await compactMessages({
      messages,
      systemPrompt: 'System prompt',
      maxTokens: 600,
      thresholdRatio: 0.5,
      keepRecentMessages: 2, // falls inside multiToolGroup; must keep whole 3-msg group!
    });
    expect(stage1.compacted).toBe(true);
    expect(stage1.clearedToolOutputs).toBe(1);
    expect(stage1.summarizedCount).toBe(0);
    expect(stage1.messages[2]?.content).toContain('[tool output cleared');
    // Verify call_2 and call_3 and their assistant message are all still intact together
    expect(stage1.messages.some((m) => m.toolCalls?.some((tc) => tc.id === 'call_2'))).toBe(true);
    expect(stage1.messages.some((m) => m.toolCallId === 'call_2')).toBe(true);
    expect(stage1.messages.some((m) => m.toolCallId === 'call_3')).toBe(true);

    // Stage 2: when still over threshold after clearing tool outputs, summarizes older groups while keeping recent pair intact
    let summarizeCalled = false;
    const stage2 = await compactMessages({
      messages,
      systemPrompt: 'System prompt',
      maxTokens: 200,
      thresholdRatio: 0.4,
      keepRecentMessages: 2,
      summarize: async (older) => {
        summarizeCalled = true;
        return `Summarized ${older.length} older messages.`;
      },
    });
    expect(summarizeCalled).toBe(true);
    expect(stage2.compacted).toBe(true);
    expect(stage2.summarizedCount).toBe(5);
    expect(stage2.summary).toContain('Summarized 5 older messages.');
    // Remaining raw tail must be exact 3-message pair-safe group [assistant(call_2,call_3), tool(call_2), tool(call_3)]
    expect(stage2.messages).toHaveLength(3);
    expect(stage2.messages[0]?.role).toBe('assistant');
    expect(stage2.messages[1]?.toolCallId).toBe('call_2');
    expect(stage2.messages[2]?.toolCallId).toBe('call_3');
  });
});
