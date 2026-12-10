import 'dotenv/config';
import { Command } from 'commander';
import { APP_VERSION, APP_NAME } from '@yukt/shared';
import { startInteractive } from './commands/interactive.js';
import { runOneShot } from './commands/one-shot.js';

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

program.parse();
