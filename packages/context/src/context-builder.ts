export interface ContextChunk {
  source: string; // file path or 'user' or 'system'
  content: string;
  tokens: number;
  priority: number;
}

export class ContextBuilder {
  private chunks: ContextChunk[] = [];
  
  constructor(private maxTokens: number) {}
  
  private estimateTokens(text: string): number {
    const words = text.split(/\s+/).length;
    return Math.ceil(words * 1.3);
  }

  addSystemPrompt(prompt: string): void {
    this.chunks.push({
      source: 'system',
      content: prompt,
      tokens: this.estimateTokens(prompt),
      priority: 100
    });
  }

  addUserMessage(message: string): void {
    this.chunks.push({
      source: 'user',
      content: message,
      tokens: this.estimateTokens(message),
      priority: 90
    });
  }

  addFileContent(path: string, content: string, priority: number): void {
    this.chunks.push({
      source: path,
      content: `File: ${path}\n\`\`\`\n${content}\n\`\`\``,
      tokens: this.estimateTokens(content) + 10,
      priority
    });
  }

  addToolResult(toolName: string, result: string): void {
    this.chunks.push({
      source: `tool:${toolName}`,
      content: `Tool ${toolName} Result:\n${result}`,
      tokens: this.estimateTokens(result) + 10,
      priority: 50
    });
  }
  
  build(): string {
    // Sort by priority descending
    const sorted = [...this.chunks].sort((a, b) => b.priority - a.priority);
    let currentTokens = 0;
    const selectedChunks: ContextChunk[] = [];

    for (const chunk of sorted) {
      if (currentTokens + chunk.tokens <= this.maxTokens) {
        selectedChunks.push(chunk);
        currentTokens += chunk.tokens;
      }
    }

    // Re-sort selected by original insertion order or some logical order (e.g. system first, user last)
    return selectedChunks.map(c => c.content).join('\n\n');
  }

  getTokenCount(): number {
    return this.chunks.reduce((sum, chunk) => sum + chunk.tokens, 0);
  }

  compact(summary: string): void {
    const summaryTokens = this.estimateTokens(summary);
    this.chunks = [
      {
        source: 'system',
        content: `Previous Context Summary: ${summary}`,
        tokens: summaryTokens,
        priority: 80
      }
    ];
  }
}
