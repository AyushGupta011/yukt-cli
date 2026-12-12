import { execFile } from 'child_process';
import console from 'node:console';
import fs from 'fs';
import os from 'os';
import path from 'path';
import process from 'node:process';
import { fileURLToPath } from 'url';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const cliDir = path.join(repoRoot, 'apps', 'cli');

async function runNpm(args, cwd) {
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return execFileAsync(npmBin, args, {
    cwd,
    shell: process.platform === 'win32',
    maxBuffer: 10 * 1024 * 1024,
  });
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'yukt-pack-smoke-'));
  const packOutDir = path.join(tempRoot, 'tarball');
  const consumerDir = path.join(tempRoot, 'consumer');
  const cacheDir = path.join(tempRoot, 'npm-cache');
  const homeDir = path.join(tempRoot, 'config');
  fs.mkdirSync(packOutDir, { recursive: true });
  fs.mkdirSync(consumerDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  try {
    // 1. Verify tarball contents cleanly via npm pack --json
    const packRes = await runNpm(
      ['pack', '--pack-destination', packOutDir, '--json', '--cache', cacheDir],
      cliDir,
    );
    const packInfo = JSON.parse(packRes.stdout.trim())[0];
    const files = (packInfo.files || []).map((f) => f.path);
    console.log(`Packed ${packInfo.filename} (${files.length} files):`, files.join(', '));

    if (!files.includes('README.md')) {
      throw new Error('Tarball missing README.md');
    }
    if (!files.includes('LICENSE')) {
      throw new Error('Tarball missing LICENSE');
    }
    if (files.some((f) => f.endsWith('.map'))) {
      throw new Error(`Tarball unexpectedly contains sourcemap(s): ${files.filter((f) => f.endsWith('.map')).join(', ')}`);
    }

    const tarballPath = path.join(packOutDir, packInfo.filename);

    // 2. Clean install inside empty temp project
    fs.writeFileSync(
      path.join(consumerDir, 'package.json'),
      JSON.stringify({ name: 'yukt-clean-smoke', version: '1.0.0', private: true }, null, 2),
      'utf8',
    );
    await runNpm(['install', tarballPath, '--no-audit', '--no-fund', '--cache', cacheDir], consumerDir);

    const cliPkgName = packInfo.name || JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8')).name;
    const installedDist = path.join(consumerDir, 'node_modules', ...String(cliPkgName).split('/'), 'dist', 'index.js');
    if (!fs.existsSync(installedDist)) {
      throw new Error(`Installed binary entry missing: ${installedDist}`);
    }

    const runYukt = async (args) => {
      return execFileAsync(process.execPath, [installedDist, ...args], {
        cwd: consumerDir,
        env: { ...process.env, YUKT_CONFIG_DIR: homeDir },
        maxBuffer: 10 * 1024 * 1024,
      });
    };

    // 3. yukt --help
    const helpRes = await runYukt(['--help']);
    if (!helpRes.stdout.includes('Yukt') || !helpRes.stdout.includes('eval')) {
      throw new Error(`Unexpected yukt --help output: ${helpRes.stdout}`);
    }
    console.log('✓ yukt --help');

    // 4. yukt policy check "git push"
    let polStdout = '';
    try {
      const polRes = await runYukt(['policy', 'check', 'git push', '--json']);
      polStdout = polRes.stdout;
    } catch (err) {
      const execErr = err;
      if (execErr && typeof execErr === 'object' && 'stdout' in execErr && execErr.code === 1) {
        polStdout = String(execErr.stdout ?? '');
      } else {
        throw err;
      }
    }
    const polJson = JSON.parse(polStdout);
    if (polJson.decision !== 'deny') {
      throw new Error(`Expected policy decision deny for git push, got ${polJson.decision}`);
    }
    console.log('✓ yukt policy check "git push" -> deny');

    // 5. One fake-provider eval inside installed clean environment
    const evalFixtures = path.join(consumerDir, 'evals', 'fixtures', '01-fix-bug');
    const evalTasks = path.join(consumerDir, 'evals', 'tasks');
    fs.cpSync(path.join(repoRoot, 'evals', 'fixtures', '01-fix-bug'), evalFixtures, {
      recursive: true,
    });
    fs.mkdirSync(evalTasks, { recursive: true });
    fs.copyFileSync(
      path.join(repoRoot, 'evals', 'tasks', '01-fix-bug.yaml'),
      path.join(evalTasks, '01-fix-bug.yaml'),
    );

    const evalRes = await runYukt(['eval', 'run', '--suite', evalTasks, '--json']);
    const evalJson = JSON.parse(evalRes.stdout);
    if (evalJson.total !== 1 || evalJson.passed !== 1) {
      throw new Error(`Expected 1/1 eval pass, got ${evalJson.passed}/${evalJson.total}`);
    }
    console.log('✓ yukt eval run (01-fix-bug) -> 1/1 PASS');
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
