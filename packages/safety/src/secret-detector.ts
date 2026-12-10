export interface SecretMatch {
  type: string;
  start: number;
  end: number;
  masked: string;
}

interface SecretPattern {
  type: string;
  regex: RegExp;
  replaceValueOnly?: boolean;
}

export class SecretDetector {
  private patterns: SecretPattern[] = [
    {
      type: 'private_key',
      regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    },
    { type: 'aws_key', regex: /AKIA[0-9A-Z]{16}/g },
    { type: 'anthropic_key', regex: /sk-ant-[a-zA-Z0-9_-]{20,}/g },
    { type: 'openai_key', regex: /sk-(?:proj-)?[a-zA-Z0-9_-]{20,}/g },
    { type: 'gemini_key', regex: /AIza[0-9A-Za-z_-]{35}/g },
    { type: 'groq_key', regex: /gsk_[a-zA-Z0-9]{20,}/g },
    { type: 'nvidia_key', regex: /nvapi-[a-zA-Z0-9_-]{20,}/g },
    {
      type: 'github_token',
      regex: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9_]{36,}|github_pat_[A-Za-z0-9_]{20,}/g,
    },
    {
      type: 'jwt_token',
      regex: /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
    },
    { type: 'bearer_token', regex: /Bearer\s+[a-zA-Z0-9._~+/-]{10,}=*/gi },
    {
      type: 'secret',
      regex: /((?:api[_-]?key|access[_-]?token|secret[_-]?key|password|passwd|auth[_-]?token|private[_-]?key)\s*[:=]\s*["']?)([^\s"']{8,})(["']?)/gi,
      replaceValueOnly: true,
    },
  ];

  detect(text: string): SecretMatch[] {
    const matches: SecretMatch[] = [];
    for (const { type, regex } of this.patterns) {
      regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        matches.push({
          type,
          start: match.index,
          end: match.index + match[0].length,
          masked: `[REDACTED_${type.toUpperCase()}]`,
        });
      }
      regex.lastIndex = 0;
    }
    return matches;
  }

  redact(text: string): string {
    let result = text;
    for (const { type, regex, replaceValueOnly } of this.patterns) {
      regex.lastIndex = 0;
      const marker = `[REDACTED_${type.toUpperCase()}]`;
      if (replaceValueOnly) {
        result = result.replace(regex, (_full, prefix: string, _val: string, suffix: string) => {
          return `${prefix}${marker}${suffix}`;
        });
      } else {
        result = result.replace(regex, marker);
      }
      regex.lastIndex = 0;
    }
    return result;
  }

  containsSecrets(text: string): boolean {
    return this.detect(text).length > 0;
  }
}
