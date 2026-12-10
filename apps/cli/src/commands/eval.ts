import * as fsp from 'fs/promises';
import * as path from 'path';
import { formatEvalTable, runEvalSuite } from '../eval/runner.js';

export interface EvalCommandOptions {
  suite?: string;
  provider?: string;
  model?: string;
  output?: string;
  json?: boolean;
}

export async function runEvalCommand(options: EvalCommandOptions): Promise<void> {
  const report = await runEvalSuite({
    suiteDir: options.suite,
    provider: options.provider,
    model: options.model,
  });

  const jsonPayload = JSON.stringify(report, null, 2);

  if (options.output) {
    const outPath = path.resolve(process.cwd(), options.output);
    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    await fsp.writeFile(outPath, `${jsonPayload}\n`, 'utf8');
  }

  if (options.json) {
    console.log(jsonPayload);
  } else {
    console.log(formatEvalTable(report));
    console.log('\n--- JSON ---');
    console.log(jsonPayload);
  }

  process.exitCode = report.failed === 0 ? 0 : 1;
}
