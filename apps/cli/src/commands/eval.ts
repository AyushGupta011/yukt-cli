import * as fsp from 'fs/promises';
import * as path from 'path';
import {
  formatEvalMatrixTable,
  formatEvalTable,
  runEvalMatrix,
  runEvalSuite,
} from '../eval/runner.js';

export interface EvalCommandOptions {
  suite?: string;
  provider?: string;
  model?: string;
  trials?: number;
  compare?: string;
  output?: string;
  json?: boolean;
}

export interface EvalMatrixCommandOptions {
  suite?: string;
  providers: string;
  trials?: number;
  output?: string;
  json?: boolean;
}

export async function runEvalCommand(options: EvalCommandOptions): Promise<void> {
  const report = await runEvalSuite({
    suiteDir: options.suite,
    provider: options.provider,
    model: options.model,
    trials: options.trials,
    comparePath: options.compare,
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

  const suiteOk = report.failed === 0;
  const regressionOk = report.regression ? report.regression.passed : true;
  process.exitCode = suiteOk && regressionOk ? 0 : 1;
}

export async function runEvalMatrixCommand(options: EvalMatrixCommandOptions): Promise<void> {
  const providers = options.providers
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (providers.length === 0) {
    throw new Error('--providers requires a comma-separated list of provider IDs.');
  }

  const matrix = await runEvalMatrix({
    suiteDir: options.suite,
    providers,
    trials: options.trials,
  });

  const jsonPayload = JSON.stringify(matrix, null, 2);
  if (options.output) {
    const outPath = path.resolve(process.cwd(), options.output);
    await fsp.mkdir(path.dirname(outPath), { recursive: true });
    await fsp.writeFile(outPath, `${jsonPayload}\n`, 'utf8');
  }

  if (options.json) {
    console.log(jsonPayload);
  } else {
    console.log(formatEvalMatrixTable(matrix));
    console.log('\n--- JSON ---');
    console.log(jsonPayload);
  }

  process.exitCode = matrix.providers.every((p) => p.passed === p.total) ? 0 : 1;
}
