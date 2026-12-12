import * as fs from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(process.cwd());

describe('Phase 9.5: Package engines and CI workflow Node.js matrix compatibility', () => {
  it('declares Node >= 20.19.0 / 22.13+ engines matching vitest 4, vite 8, and eslint 10', () => {
    const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      engines?: { node?: string };
    };
    const cliPkg = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'apps', 'cli', 'package.json'), 'utf8'),
    ) as {
      engines?: { node?: string };
    };

    expect(rootPkg.engines?.node).toContain('20.19.0');
    expect(rootPkg.engines?.node).toContain('22.13.0');
    expect(cliPkg.engines?.node).toContain('20.19.0');
    expect(cliPkg.engines?.node).toContain('22.13.0');
  });

  it('configures CI to test on both Node 20 LTS+ and Node 22 and uses compliant node-version in all workflows', () => {
    const ciContent = fs.readFileSync(
      path.join(ROOT, '.github', 'workflows', 'ci.yml'),
      'utf8',
    );
    expect(ciContent).toMatch(/os:\s*\[ubuntu-latest,\s*windows-latest\]/);
    expect(ciContent).toMatch(/node:\s*\['20\.x',\s*'22\.x'\]/);
    expect(ciContent).toContain('node-version: ${{ matrix.node }}');

    for (const wf of ['security-audit.yml', 'nightly-eval.yml']) {
      const content = fs.readFileSync(path.join(ROOT, '.github', 'workflows', wf), 'utf8');
      expect(content).toMatch(/node-version:\s*['"]22\.x['"]/);
    }
  });
});
