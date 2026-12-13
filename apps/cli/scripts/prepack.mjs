import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(cliDir, '..', '..');
const pkgPath = path.join(cliDir, 'package.json');
const bakPath = path.join(cliDir, '.prepack-package.json.bak');

let pkgName = 'yukt-cli';
let pkgVersion = '0.1.1';
if (!fs.existsSync(bakPath)) {
  const rawPkg = fs.readFileSync(pkgPath, 'utf8');
  fs.writeFileSync(bakPath, rawPkg, 'utf8');

  const pkg = JSON.parse(rawPkg);
  pkgName = pkg.name || pkgName;
  pkgVersion = pkg.version || pkgVersion;
  if (pkg.dependencies && typeof pkg.dependencies === 'object') {
    const filtered = {};
    for (const [name, version] of Object.entries(pkg.dependencies)) {
      if (!name.startsWith('@yukt/')) {
        filtered[name] = version;
      }
    }
    pkg.dependencies = filtered;
  }
  fs.writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
} else {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  pkgName = pkg.name || pkgName;
  pkgVersion = pkg.version || pkgVersion;
}

for (const docFile of ['README.md', 'LICENSE']) {
  const src = path.join(repoRoot, docFile);
  const dest = path.join(cliDir, docFile);
  if (fs.existsSync(src)) {
    if (docFile === 'README.md') {
      const cdnBase = `https://cdn.jsdelivr.net/npm/${pkgName}@${pkgVersion}/assets/`;
      const ghBlob = 'https://github.com/AyushGupta011/yukt-cli/blob/main/';
      const ghTree = 'https://github.com/AyushGupta011/yukt-cli/tree/main/';
      const content = fs
        .readFileSync(src, 'utf8')
        .replace(/\.\/apps\/cli\/assets\//g, cdnBase)
        .replace(/\]\(\.\/evals\/tasks\)/g, `](${ghTree}evals/tasks)`)
        .replace(/\]\(\.\/(docs\/[^)]+|evals\/[^)]+|CONTRIBUTING\.md|CHANGELOG\.md|LICENSE)\)/g, `](${ghBlob}$1)`)
        .replace(/href="\.\/(LICENSE|CONTRIBUTING\.md|CHANGELOG\.md|docs\/[^"]+)"/g, `href="${ghBlob}$1"`);
      fs.writeFileSync(dest, content, 'utf8');
    } else {
      fs.copyFileSync(src, dest);
    }
  }
}
