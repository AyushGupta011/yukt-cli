import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliDir = path.resolve(__dirname, '..');
const pkgPath = path.join(cliDir, 'package.json');
const bakPath = path.join(cliDir, '.prepack-package.json.bak');

if (fs.existsSync(bakPath)) {
  const original = fs.readFileSync(bakPath, 'utf8');
  fs.writeFileSync(pkgPath, original, 'utf8');
  fs.rmSync(bakPath, { force: true });
}

for (const docFile of ['README.md', 'LICENSE']) {
  const dest = path.join(cliDir, docFile);
  if (fs.existsSync(dest)) {
    fs.rmSync(dest, { force: true });
  }
}
