import * as fs from 'fs';
import * as path from 'path';

function expandTarget(pattern) {
  const parts = pattern.split(/[\\/]+/).filter(Boolean);
  if (!parts.includes('*')) {
    return [path.resolve(process.cwd(), pattern)];
  }
  let currentDirs = [path.isAbsolute(pattern) ? path.parse(pattern).root : process.cwd()];
  for (const part of parts) {
    const nextDirs = [];
    for (const dir of currentDirs) {
      if (part === '*') {
        try {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory()) {
              nextDirs.push(path.join(dir, entry.name));
            }
          }
        } catch {
          // Directory does not exist yet
        }
      } else {
        nextDirs.push(path.join(dir, part));
      }
    }
    currentDirs = nextDirs;
  }
  return currentDirs;
}

const targets = process.argv.slice(2);
const roots = targets.length > 0 ? targets : ['dist'];

for (const pattern of roots) {
  for (const resolved of expandTarget(pattern)) {
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
