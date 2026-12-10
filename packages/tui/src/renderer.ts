import { marked } from 'marked';
import { markedTerminal } from 'marked-terminal';
import chalk from 'chalk';
import highlight from 'cli-highlight';

marked.use(markedTerminal({
  highlight: (code: string, lang: string) => {
    return highlightCode(code, lang || 'typescript');
  }
} as any) as any);

export function renderMarkdown(text: string): string {
  if (!text) return '';
  return marked(text) as string;
}

export function highlightCode(code: string, language?: string): string {
  if (!language) return code;
  try {
    return highlight(code, { language });
  } catch (e) {
    return code;
  }
}

export function renderDiff(diff: string): string {
  const lines = diff.split('\n');
  return lines.map(line => {
    if (line.startsWith('+')) return chalk.green(line);
    if (line.startsWith('-')) return chalk.red(line);
    if (line.startsWith('@')) return chalk.cyan(line);
    return line;
  }).join('\n');
}
