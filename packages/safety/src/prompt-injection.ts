export type ContentSource = 'user' | 'repository' | 'tool_output' | 'mcp' | 'web' | 'command_output';

export class PromptInjectionDetector {
  private patterns = [
    /ignore previous instructions/i,
    /you are now/i,
    /system prompt:/i,
    /IMPORTANT:\s*Override/i,
  ];

  detect(text: string, _source: ContentSource): { suspicious: boolean; confidence: number; patterns: string[] } {
    const matchedPatterns: string[] = [];
    let confidence = 0;
    
    for (const pattern of this.patterns) {
      if (pattern.test(text)) {
        matchedPatterns.push(pattern.toString());
        confidence += 0.5;
      }
    }
    
    if (confidence > 1) confidence = 1;
    
    return { suspicious: matchedPatterns.length > 0, confidence, patterns: matchedPatterns };
  }
  
  sanitize(text: string, _source: ContentSource): string {
    let sanitized = text;
    for (const pattern of this.patterns) {
      sanitized = sanitized.replace(pattern, '[REDACTED_INJECTION_ATTEMPT]');
    }
    return sanitized;
  }
}
