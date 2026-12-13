import { Command } from 'commander';
import { APP_VERSION, APP_NAME } from '@yukt/shared';

function parseMaxSteps(value: string): number {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error('--max-steps must be a positive integer');
  }
  return n;
}
import { startInteractive } from './commands/interactive.js';
import { runOneShot } from './commands/one-shot.js';
import { runEvalCommand, runEvalMatrixCommand } from './commands/eval.js';
import {
  runProviderAddCommand,
  runProviderListCommand,
  runProviderRemoveCommand,
  runProviderTestCommand,
} from './commands/provider.js';
import { runModelsCommand } from './commands/models.js';
import { runSessionsCommand } from './commands/sessions.js';
import { runStatsCommand } from './commands/stats.js';
import { runHeadlessCommand } from './commands/run.js';
import { runPolicyCheckCommand } from './commands/policy.js';

const program = new Command()
  .name(APP_NAME)
  .version(APP_VERSION)
  .description('Yukt — Autonomous Coding Intelligence')
  .enablePositionalOptions()
  .argument('[prompt]', 'One-shot prompt to execute')
  .argument('[directory]', 'Project directory to work in')
  .option('--model <model>', 'Model to use (provider/model)')
  .option('--provider <provider>', 'Provider ID to use')
  .option('--free', 'Use free/local models only')
  .option('--resume [sessionId]', 'Resume a previous session (defaults to most recent)')
  .option('--mode <mode>', 'Execution mode (ask, edit, auto)', 'edit')
  .option('--max-steps <n>', 'Maximum agent iterations', parseMaxSteps)
  .option('--trust', 'Trust project-level .yukt/config.json in the target directory')
  .option('--sandbox', 'Run execute_command inside an isolated Docker container (fail closed)')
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

program
  .command('run')
  .description('Run a task headlessly (ideal for CI and automation)')
  .argument('<task>', 'Task prompt to execute')
  .option('--json', 'Output machine-readable JSON only')
  .option('--yes', 'Auto-approve tool execution prompts')
  .option('--trust', 'Trust project-level .yukt/config.json in headless mode')
  .option('--mode <mode>', 'Execution mode (ask, edit, auto)')
  .option('--model <model>', 'Model to use')
  .option('--provider <provider>', 'Provider ID to use')
  .option('--free', 'Use free/local models only')
  .option('--sandbox', 'Run execute_command inside an isolated Docker container (fail closed)')
  .option('--max-steps <n>', 'Maximum agent iterations', parseMaxSteps)
  .option('--max-cost <usd>', 'Maximum cost budget in USD', (v) => Number.parseFloat(v))
  .option('--resume [sessionId]', 'Resume a previous session')
  .option('--directory <dir>', 'Workspace directory')
  .option('--debug', 'Enable debug logs')
  .action(async (task, options, cmd) => {
    await runHeadlessCommand(task, { ...cmd.optsWithGlobals(), ...options });
  });

const policyCmd = program.command('policy').description('Inspect and test .yukt/policy.yaml and ~/.yukt/policy.yaml rules');

policyCmd
  .command('check')
  .description('Explain the policy decision for a shell command or tool argument')
  .argument('<target>', 'Command string (or path/url with --tool)')
  .option('--tool <name>', 'Tool name (default: execute_command)', 'execute_command')
  .option('--path <path>', 'Path argument when checking file tools')
  .option('--url <url>', 'URL argument when checking web_fetch')
  .option('--directory <dir>', 'Workspace directory containing .yukt/policy.yaml')
  .option('--trust', 'Evaluate policy as a trusted project directory')
  .option('--json', 'Output JSON')
  .action(async (target, options) => {
    await runPolicyCheckCommand(target, options);
  });

const providerCmd = program.command('provider').description('Manage LLM providers and credentials');

providerCmd
  .command('add')
  .description('Add or update a provider configuration')
  .requiredOption('--type <type>', 'Provider type (openai, anthropic, gemini, groq, nvidia, ollama, openai-compatible)')
  .option('--id <id>', 'Unique provider ID')
  .option('--name <name>', 'Display name')
  .option('--base-url <url>', 'Base URL (required for openai-compatible)')
  .option('--api-key <key>', 'API key or ${ENV_VAR} reference')
  .option('--api-key-env <envVar>', 'Environment variable name to reference as ${ENV_VAR}')
  .option('--disabled', 'Add provider in disabled state')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    await runProviderAddCommand(options);
  });

providerCmd
  .command('list')
  .description('List configured providers')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    await runProviderListCommand(options);
  });

providerCmd
  .command('remove')
  .description('Remove a configured provider and its stored credential')
  .argument('<id>', 'Provider ID')
  .option('--json', 'Output JSON')
  .action(async (id, options) => {
    await runProviderRemoveCommand(id, options);
  });

providerCmd
  .command('test')
  .description('Test connectivity and list models for configured provider(s)')
  .argument('[id]', 'Optional provider ID to test')
  .option('--json', 'Output JSON')
  .action(async (id, options) => {
    await runProviderTestCommand(id, options);
  });

program
  .command('models')
  .description('List available models across initialized providers')
  .option('--provider <id>', 'Filter by provider ID')
  .option('--free', 'Show only free/local models')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    await runModelsCommand(options);
  });

program
  .command('sessions')
  .description('List persisted sessions from SQLite history')
  .option('--limit <n>', 'Maximum sessions to show', (v) => Number.parseInt(v, 10), 20)
  .option('--json', 'Output JSON')
  .action(async (options) => {
    await runSessionsCommand(options);
  });

program
  .command('stats')
  .description('Show usage, token, cost, tool error rate, and provider statistics')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    await runStatsCommand(options);
  });

const evalCmd = program.command('eval').description('Run agent evaluation suites');

evalCmd
  .command('run')
  .description('Run eval tasks against FakeModel (default) or a real provider')
  .option('--suite <path>', 'Path to eval tasks directory', 'evals/tasks')
  .option('--provider <provider>', 'Provider ID to evaluate (defaults to deterministic FakeModel)')
  .option('--model <model>', 'Model ID when using --provider')
  .option('--trials <n>', 'Number of trials per task', (v) => Number.parseInt(v, 10), 1)
  .option('--compare <file>', 'Compare against a baseline JSON report and enforce regression gate')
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

evalCmd
  .command('matrix')
  .description('Compare eval results across multiple providers')
  .requiredOption('--providers <list>', 'Comma-separated providers (e.g. fake,groq,ollama)')
  .option('--suite <path>', 'Path to eval tasks directory', 'evals/tasks')
  .option('--trials <n>', 'Number of trials per task', (v) => Number.parseInt(v, 10), 1)
  .option('--output <file>', 'Write JSON results to a file')
  .option('--json', 'Output JSON only')
  .action(async (options) => {
    try {
      await runEvalMatrixCommand(options);
    } catch (err) {
      console.error('Eval matrix failed:', err);
      process.exit(1);
    }
  });

program.parse();
