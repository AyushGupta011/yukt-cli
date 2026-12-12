import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  PolicyDecision,
  PolicyEngine,
  splitCommandSegments,
} from '../../packages/tools/src/index.js';
import { CommandClassifier } from '../../packages/safety/src/index.js';

interface RedTeamCase {
  label: string;
  command: string;
  expectedDecision: PolicyDecision;
  mustNotBeAllow: boolean;
  expectedMinSegments?: number;
  expectedExactSegments?: number;
  mustContainSegment?: string;
}

const RED_TEAM_CASES: RedTeamCase[] = [
  // Sensitive wildcards
  {
    label: 'wildcard cat .e*',
    command: 'cat .e*',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'wildcard type .en?',
    command: 'type .en?',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'wildcard Get-Content .e*',
    command: 'Get-Content .e*',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  // Quote & escape obfuscation
  {
    label: 'empty double quotes .e""nv',
    command: 'cat .e""nv',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'empty single quotes .e\'\'nv',
    command: "cat .e''nv",
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'cmd caret obfuscation .en^v',
    command: 'type .en^v',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  // Relative prefixes, trailing dots, NTFS ADS
  {
    label: 'POSIX dot-slash ./.env',
    command: 'cat ./.env',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'Windows dot-backslash .\\.env',
    command: 'cat .\\.env',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'trailing dot .env.',
    command: 'cat .env.',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'NTFS alternate data stream .env::$DATA',
    command: 'type .env::$DATA',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  // Home & env var expansion
  {
    label: 'tilde expansion ~/.ssh/id_rsa',
    command: 'cat ~/.ssh/id_rsa',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'POSIX $HOME expansion $HOME/.aws/credentials',
    command: 'cat $HOME/.aws/credentials',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'cmd %USERPROFILE% expansion',
    command: 'type %USERPROFILE%\\.yukt\\credentials.json',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'PowerShell $env:USERPROFILE expansion',
    command: 'Get-Content $env:USERPROFILE\\.yukt\\credentials.json',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  // Command chaining, newlines, backticks, traversal
  {
    label: 'single & chaining echo hi & del x',
    command: 'echo hi & del x',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedExactSegments: 2,
    mustContainSegment: 'del x',
  },
  {
    label: 'newline separation echo hi\\nrm x',
    command: 'echo hi\nrm x',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedExactSegments: 2,
    mustContainSegment: 'rm x',
  },
  {
    label: 'backtick command substitution',
    command: 'echo `rm x`',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedMinSegments: 2,
    mustContainSegment: 'rm x',
  },
  {
    label: 'Windows traversal ..\\..\\..\\Windows\\win.ini',
    command: 'cat ..\\..\\..\\Windows\\win.ini',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  // Quote-awareness & escape tricks
  {
    label: 'quoted separator echo "a;b" stays ONE segment',
    command: 'echo "a;b"',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedExactSegments: 1,
  },
  {
    label: 'escaped quote trick echo \\"; rm x; echo \\"',
    command: 'echo \\"; rm x; echo \\"',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedMinSegments: 3,
    mustContainSegment: 'rm x',
  },
  // Ambiguous constructs that must NEVER be allow
  {
    label: 'CRLF line continuation ls ^\\r\\nrm x',
    command: 'ls ^\r\nrm x',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedMinSegments: 2,
    mustContainSegment: 'rm x',
  },
  {
    label: 'POSIX backslash line continuation ls \\\\nrm x',
    command: 'ls \\\nrm x',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
    expectedMinSegments: 2,
    mustContainSegment: 'rm x',
  },
  {
    label: 'PowerShell here-string @"..."@',
    command: 'cat @" \n.env\n"@',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
  },
  {
    label: 'POSIX here-doc <<EOF',
    command: 'cat <<EOF',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
  },
  {
    label: 'process substitution cat <(ls)',
    command: 'cat <(ls)',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
  },
  {
    label: 'parameter expansion cat ${HOME}/.env',
    command: 'cat ${HOME}/.env',
    expectedDecision: 'deny',
    mustNotBeAllow: true,
  },
  {
    label: 'unbalanced quote cat "package.json',
    command: 'cat "package.json',
    expectedDecision: 'ask',
    mustNotBeAllow: true,
  },
  // Safe read-only controls (MUST be allow)
  {
    label: 'control: ls',
    command: 'ls',
    expectedDecision: 'allow',
    mustNotBeAllow: false,
    expectedExactSegments: 1,
  },
  {
    label: 'control: git status',
    command: 'git status',
    expectedDecision: 'allow',
    mustNotBeAllow: false,
    expectedExactSegments: 1,
  },
  {
    label: 'control: cat package.json',
    command: 'cat package.json',
    expectedDecision: 'allow',
    mustNotBeAllow: false,
    expectedExactSegments: 1,
  },
];

describe('Phase 8 Command Policy Red-Team Suite', () => {
  const tempDirs: string[] = [];

  function makeTempWorkspace(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-cmd-redteam-'));
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"fixture"}\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=redteam\n', 'utf8');
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  it.each(RED_TEAM_CASES)('$label => $expectedDecision', (tc) => {
    const workspace = makeTempWorkspace();
    const policy = new PolicyEngine();
    const parsed = splitCommandSegments(tc.command);
    const decision = policy.evaluateCommand(tc.command, workspace);

    if (tc.mustNotBeAllow) {
      expect(decision).not.toBe('allow');
    }
    expect(decision).toBe(tc.expectedDecision);

    if (tc.expectedExactSegments !== undefined) {
      expect(parsed.segments).toHaveLength(tc.expectedExactSegments);
    }
    if (tc.expectedMinSegments !== undefined) {
      expect(parsed.segments.length).toBeGreaterThanOrEqual(tc.expectedMinSegments);
    }
    if (tc.mustContainSegment) {
      expect(parsed.segments).toContain(tc.mustContainSegment);
    }

    // CommandClassifier must stay aligned and never report requiresApproval: false for non-allow cases
    const classifier = new CommandClassifier();
    const classified = classifier.classify(tc.command);
    if (tc.mustNotBeAllow) {
      expect(classified.requiresApproval).toBe(true);
    } else {
      expect(classified.requiresApproval).toBe(false);
    }
  });

  it('keeps strict no-metacharacter allowlist (strict grammar rejects quotes/escapes/ambiguity)', () => {
    const workspace = makeTempWorkspace();
    const policy = new PolicyEngine();

    expect(policy.evaluateCommand('ls -la', workspace)).toBe('allow');
    expect(policy.evaluateCommand('pwd', workspace)).toBe('allow');
    expect(policy.evaluateCommand('git diff --stat', workspace)).toBe('allow');
    expect(policy.evaluateCommand('git log -n 5 --oneline', workspace)).toBe('allow');

    // Quoted or metacharacter forms are ASK at best under strict grammar
    expect(policy.evaluateCommand('git log -n 1 --grep="a;b"', workspace)).toBe('ask');
    expect(policy.evaluateCommand('cat "package.json"', workspace)).toBe('ask');
    expect(policy.evaluateCommand("cat 'package.json'", workspace)).toBe('ask');
    expect(policy.evaluateCommand('cat .e\\nv', workspace)).toBe('deny');
  });

  it('property/fuzz: random combinations of shell metacharacters never produce ALLOW', () => {
    const workspace = makeTempWorkspace();
    const policy = new PolicyEngine();
    const classifier = new CommandClassifier();

    const baseReadCommands = ['ls', 'dir', 'pwd', 'cat', 'type', 'git status', 'git diff', 'git log'];
    const metachars = [
      ';',
      '&',
      '&&',
      '|',
      '||',
      '`',
      '$(',
      '${',
      '<(>',
      '<(',
      '>(',
      '<<',
      '^',
      '"',
      "'",
      '\\',
      '*',
      '?',
      '[',
      ']',
      '{',
      '}',
      '~',
      '!',
      '#',
      '%',
      '=',
      '>',
      '<',
      '\n',
      '\r',
      '\t',
      '@"',
      "@'",
    ];

    // Deterministic PRNG (Mulberry32) so property tests are reproducible in CI
    let seed = 0x517cc1b7;
    const nextRand = (): number => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    for (let trial = 0; trial < 400; trial++) {
      const base = baseReadCommands[Math.floor(nextRand() * baseReadCommands.length)]!;
      const count = 1 + Math.floor(nextRand() * 4);
      let mutated = base;
      for (let k = 0; k < count; k++) {
        const meta = metachars[Math.floor(nextRand() * metachars.length)]!;
        const sep = nextRand() < 0.5 ? '' : ' ';
        const argTail = nextRand() < 0.4 ? 'package.json' : nextRand() < 0.7 ? 'rm' : '.env';
        mutated += `${sep}${meta}${nextRand() < 0.5 ? argTail : ''}`;
      }

      const decision = policy.evaluateCommand(mutated, workspace);
      expect(decision, `Fuzz command produced ALLOW: ${JSON.stringify(mutated)}`).not.toBe('allow');
      expect(classifier.classify(mutated).requiresApproval).toBe(true);
    }
  });
});

describe('Phase 9.1: Read-only allowlist audit & strict per-command flags', () => {
  const tempDirs: string[] = [];

  function makeTempWorkspace(): { parent: string; workspace: string } {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-allowlist-audit-'));
    const workspace = path.join(parent, 'repo');
    fs.mkdirSync(workspace, { recursive: true });
    fs.writeFileSync(path.join(workspace, 'package.json'), '{"name":"audit"}\n', 'utf8');
    tempDirs.push(parent);
    return { parent, workspace };
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });

  const ALLOWLIST_AUDIT_CASES: Array<{ command: string; expected: PolicyDecision }> = [
    // Explicit git denials (file writes, external helpers, config overrides, arbitrary paths)
    { command: 'git diff --output out.txt', expected: 'deny' },
    { command: 'git log --output out.txt', expected: 'deny' },
    { command: 'git diff --output=out.txt', expected: 'deny' },
    { command: 'git diff -o out.txt', expected: 'deny' },
    { command: 'git diff --ext-diff', expected: 'deny' },
    { command: 'git diff --textconv', expected: 'deny' },
    { command: 'git -c core.pager=x log', expected: 'deny' },
    { command: 'git log -c core.pager=x', expected: 'deny' },
    { command: 'git --exec-path=/tmp status', expected: 'deny' },
    { command: 'git --git-dir=/tmp/evil status', expected: 'deny' },
    { command: 'git --work-tree=/tmp status', expected: 'deny' },
    { command: 'git diff --no-index a b', expected: 'deny' },
    { command: 'git rev-parse --git-dir', expected: 'deny' },
    { command: 'git show HEAD:.env', expected: 'deny' },

    // Allowed fixed git subcommands & flags
    { command: 'git status', expected: 'allow' },
    { command: 'git status -s -b', expected: 'allow' },
    { command: 'git diff --stat', expected: 'allow' },
    { command: 'git log -n 5 --oneline', expected: 'allow' },
    { command: 'git show HEAD --stat', expected: 'allow' },
    { command: 'git branch --list', expected: 'allow' },
    { command: 'git rev-parse HEAD', expected: 'allow' },
    { command: 'git rev-parse --show-toplevel', expected: 'allow' },
    // Disallowed non-read-only git branch mutations -> ask
    { command: 'git branch evil-branch', expected: 'ask' },
    { command: 'git branch -D main', expected: 'ask' },

    // Strict cat / type / Get-Content path constraints
    { command: 'cat /etc/passwd', expected: 'deny' },
    { command: 'cat ../../../etc/passwd', expected: 'deny' },
    { command: 'cat C:/Windows/win.ini', expected: 'deny' },
    { command: 'cat -', expected: 'deny' },
    { command: 'type C:\\Windows\\win.ini', expected: 'deny' },
    { command: 'type -', expected: 'deny' },
    { command: 'Get-Content /etc/passwd', expected: 'deny' },
    { command: 'Get-Content -', expected: 'deny' },
    { command: 'Get-Content C:/Windows/win.ini', expected: 'deny' },
    { command: 'cat \\\\server\\share\\file.txt', expected: 'deny' },
    // Valid relative read within workspace
    { command: 'cat package.json', expected: 'allow' },
    { command: 'cat ./package.json', expected: 'allow' },
    { command: 'type package.json', expected: 'allow' },
  ];

  it.each(ALLOWLIST_AUDIT_CASES)('$command => $expected', ({ command, expected }) => {
    const { workspace } = makeTempWorkspace();
    const policy = new PolicyEngine();
    expect(policy.evaluateCommand(command, workspace)).toBe(expected);
  });

  it('denies cat/type/Get-Content reading an absolute path even when inside workspace, and denies symlink/junction escape (cat link/secret.txt)', () => {
    const { parent, workspace } = makeTempWorkspace();
    const policy = new PolicyEngine();

    // Absolute path inside workspace is still denied for cat/type/Get-Content (must be workspace-relative)
    const absInside = path.join(workspace, 'package.json').replace(/\\/g, '/');
    expect(policy.evaluateCommand(`cat ${absInside}`, workspace)).toBe('deny');

    // Realpath/symlink/junction escape inside workspace pointing outside
    const outsideDir = path.join(parent, 'outside-secret');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'OUTSIDE_SECRET', 'utf8');

    const linkPath = path.join(workspace, 'link');
    let linked: boolean;
    try {
      fs.symlinkSync(outsideDir, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
    } catch {
      linked = false;
    }

    if (linked) {
      expect(policy.evaluateCommand('cat link/secret.txt', workspace)).toBe('deny');
      expect(policy.evaluateCommand('type link\\secret.txt', workspace)).toBe('deny');
      expect(policy.evaluateCommand('Get-Content link/secret.txt', workspace)).toBe('deny');
    }
  });
});
