import { Command } from 'commander';
import { APP_VERSION, APP_NAME } from '@yukt/shared';
import { startInteractive } from './commands/interactive.js';
import { runOneShot } from './commands/one-shot.js';
import { runEvalCommand } from './commands/eval.js';

const program = new Command()
  .name(APP_NAME)
  .version(APP_VERSION)
  .description('Yukt — Autonomous Coding Intelligence')
  .argument('[prompt]', 'One-shot prompt to execute')
  .argument('[directory]', 'Project directory to work in')
  .option('--model <model>', 'Model to use (provider/model)')
  .option('--free', 'Use free/local models only')
  .option('--resume <sessionId>', 'Resume a previous session')
  .option('--mode <mode>', 'Execution mode (ask, edit, auto)', 'edit')
  .option('--debug', 'Enable debug mode')
  .action(async (prompt, directory, options) => {
    try {
      if (prompt) {
        await runOneShot(prompt, { ...options, directory });
      } else {
        await startInteractive({ ...options, directory });
      }
    } catch (err) {
      console.error('Fatal error:', err);
      process.exit(1);
    }
  });

const evalCmd = program.command('eval').description('Run agent evaluation suites');

evalCmd
  .command('run')
  .description('Run eval tasks against FakeModel (default) or a real provider')
  .option('--suite <path>', 'Path to eval tasks directory', 'evals/tasks')
  .option('--provider <provider>', 'Provider ID to evaluate (defaults to deterministic FakeModel)')
  .option('--model <model>', 'Model ID when using --provider')
  .option('--output <file>', 'Write JSON results to a file')
  .option('--json', 'Output JSON only')
  .action(async (options) => {
    try {
      await runEvalCommand(options);
    } catch (err) {
      console.error('Eval failed:', err);
      process.exit(1);
    }
  });

program.parse();
