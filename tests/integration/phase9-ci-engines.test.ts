import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(process.cwd());

describe('Phase 9/9b: Package engines and CI workflow Node.js matrix compatibility', () => {
  it('keeps strict dev engines at monorepo root and sets apps/cli engines to the minimum required by runtime deps', () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      engines?: { node?: string };
      packageManager?: string;
    };
    const cliPkg = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'apps', 'cli', 'package.json'), 'utf8'),
    ) as {
      engines?: { node?: string };
      dependencies?: Record<string, string>;
    };

    expect(rootPkg.engines?.node).toBe('^20.19.0 || ^22.13.0 || >=24.0.0');
    expect(rootPkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+$/);
    expect(cliPkg.engines?.node).toBe('20 || >=22');
    expect(cliPkg.engines?.node).not.toContain('20.19.0');
  });

  it('configures CI to test on both Node 20 LTS+ and Node 22 and uses compliant node-version in all workflows', () => {
    const ciContent = fs.readFileSync(
      path.join(ROOT, '.github', 'workflows', 'ci.yml'),
      'utf8',
    );
    expect(ciContent).toMatch(/os:\s*\[ubuntu-latest,\s*windows-latest\]/);
    expect(ciContent).toMatch(/node:\s*\['20\.x',\s*'22\.x'\]/);
    expect(ciContent).toContain('node-version: ${{ matrix.node }}');

    for (const wf of ['ci.yml', 'security-audit.yml', 'nightly-eval.yml']) {
      const content = fs.readFileSync(path.join(ROOT, '.github', 'workflows', wf), 'utf8');
      expect(content).toContain('pnpm/action-setup@v4');
      // Avoid conflicting with root package.json packageManager field
      expect(content).not.toMatch(/uses:\s*pnpm\/action-setup@v4\s*\r?\n\s*with:\s*\r?\n\s*version:/);
    }

    for (const wf of ['security-audit.yml', 'nightly-eval.yml']) {
      const content = fs.readFileSync(path.join(ROOT, '.github', 'workflows', wf), 'utf8');
      expect(content).toMatch(/node-version:\s*['"]22\.x['"]/);
    }
  });
});
