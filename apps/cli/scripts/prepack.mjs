import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(cliDir, '..', '..');
const pkgPath = path.join(cliDir, 'package.json');
const bakPath = path.join(cliDir, '.prepack-package.json.bak');

if (!fs.existsSync(bakPath)) {
  const rawPkg = fs.readFileSync(pkgPath, 'utf8');
  fs.writeFileSync(bakPath, rawPkg, 'utf8');

  const pkg = JSON.parse(rawPkg);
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
}

for (const docFile of ['README.md', 'LICENSE']) {
  const src = path.join(repoRoot, docFile);
  const dest = path.join(cliDir, docFile);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dest);
  }
}
