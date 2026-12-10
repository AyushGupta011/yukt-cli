import { countTokens } from './token-counter.js';

export interface ContextChunk {
  source: string; // 'system' | 'summary' | file path
  content: string;
  tokens: number;
  priority: number;
}

export class ContextBuilder {
  private chunks: ContextChunk[] = [];
  private model?: string;

  constructor(private maxTokens: number, model?: string) {
    this.model = model;
  }

  getMaxTokens(): number {
    return this.maxTokens;
  }

  setMaxTokens(maxTokens: number): void {
    this.maxTokens = maxTokens;
  }

  setModel(model: string): void {
    this.model = model;
  }

  private estimateTokens(text: string): number {
    return countTokens(text, this.model);
  }

  addSystemPrompt(prompt: string): void {
    if (!prompt) return;
    if (this.chunks.some((c) => c.source === 'system' && c.content === prompt)) {
      return;
    }
    this.chunks.push({
      source: 'system',
      content: prompt,
      tokens: this.estimateTokens(prompt),
      priority: 100,
    });
  }

  addFileContent(filePath: string, content: string, priority: number): void {
    const formatted = `File: ${filePath}\n\`\`\`\n${content}\n\`\`\``;
    this.chunks = this.chunks.filter((c) => c.source !== filePath);
    this.chunks.push({
      source: filePath,
      content: formatted,
      tokens: this.estimateTokens(formatted),
      priority,
    });
  }

  setSummary(summary: string): void {
    this.chunks = this.chunks.filter((c) => c.source !== 'summary');
    const trimmed = summary.trim();
    if (!trimmed) return;
    const formatted = `Previous Conversation Summary:\n${trimmed}`;
    this.chunks.push({
      source: 'summary',
      content: formatted,
      tokens: this.estimateTokens(formatted),
      priority: 95,
    });
  }

  getSummary(): string | undefined {
    return this.chunks.find((c) => c.source === 'summary')?.content;
  }

  clear(): void {
    this.chunks = this.chunks.filter((c) => c.source === 'system');
  }

  build(): string {
    const sorted = [...this.chunks].sort((a, b) => b.priority - a.priority);
    let currentTokens = 0;
    const selectedChunks: ContextChunk[] = [];

    for (const chunk of sorted) {
      if (currentTokens + chunk.tokens <= this.maxTokens) {
        selectedChunks.push(chunk);
        currentTokens += chunk.tokens;
      }
    }

    return selectedChunks.map((c) => c.content).join('\n\n');
  }

  getTokenCount(): number {
    const built = this.build();
    return countTokens(built, this.model);
  }
}
