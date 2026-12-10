import { marked, type MarkedExtension } from 'marked';
import { markedTerminal } from 'marked-terminal';
import chalk from 'chalk';
import highlight from 'cli-highlight';

type MarkedTerminalFactory = (options: {
  highlight?: (code: string, lang: string) => string;
}) => MarkedExtension;

const terminalPlugin = (markedTerminal as unknown as MarkedTerminalFactory)({
  highlight: (code: string, lang: string) => highlightCode(code, lang || 'typescript'),
});

marked.use(terminalPlugin);

export function renderMarkdown(text: string): string {
  if (!text) return '';
  return marked(text) as string;
}

export function highlightCode(code: string, language?: string): string {
  if (!language) return code;
  try {
    return highlight(code, { language });
  } catch (_e) {
    return code;
  }
}

export function renderDiff(diff: string): string {
  const lines = diff.split('\n');
  return lines
    .map((line) => {
      if (line.startsWith('+')) return chalk.green(line);
      if (line.startsWith('-')) return chalk.red(line);
      if (line.startsWith('@')) return chalk.cyan(line);
      return line;
    })
    .join('\n');
}
