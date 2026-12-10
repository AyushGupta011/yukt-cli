export interface SecretMatch {
  type: string;
  start: number;
  end: number;
  masked: string;
}

export class SecretDetector {
  private patterns: { type: string, regex: RegExp }[] = [
    { type: 'aws_key', regex: /(AKIA[0-9A-Z]{16})/g },
    { type: 'api_key', regex: /(sk-[a-zA-Z0-9]{32,})/g },
    { type: 'bearer_token', regex: /(Bearer\s+[a-zA-Z0-9\-\._~+\/]+=*)/ig },
    { type: 'private_key', regex: /(-----BEGIN (RSA|OPENSSH) PRIVATE KEY-----\n[\s\S]*?\n-----END (RSA|OPENSSH) PRIVATE KEY-----)/g },
  ];
  
  detect(text: string): SecretMatch[] {
    const matches: SecretMatch[] = [];
    for (const { type, regex } of this.patterns) {
      let match;
      while ((match = regex.exec(text)) !== null) {
        matches.push({
          type,
          start: match.index,
          end: match.index + match[0].length,
          masked: '[REDACTED_' + type.toUpperCase() + ']',
        });
      }
    }
    return matches;
  }
  
  redact(text: string): string {
    let result = text;
    for (const { type, regex } of this.patterns) {
      result = result.replace(regex, '[REDACTED_' + type.toUpperCase() + ']');
    }
    return result;
  }
  
  containsSecrets(text: string): boolean {
    return this.detect(text).length > 0;
  }
}
