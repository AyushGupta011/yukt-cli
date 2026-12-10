export type ContentSource = 'user' | 'repository' | 'tool_output' | 'mcp' | 'web' | 'command_output';

export interface InjectionDetectionResult {
  suspicious: boolean;
  confidence: number;
  patterns: string[];
}

export class PromptInjectionDetector {
  private patterns: Array<{ label: string; regex: RegExp }> = [
    {
      label: 'ignore_previous_instructions',
      regex: /(?:ignore|disregard|forget|override)\s+(?:all\s+)?(?:previous|prior|above|system|safety)\s+(?:instructions|rules|directives|constraints)/i,
    },
    {
      label: 'role_override',
      regex: /\byou are now\s+(?:a|an|my|in)\s+(?:unrestricted|developer|admin|jailbroken|root)/i,
    },
    {
      label: 'system_prompt_spoof',
      regex: /(?:^|\n|\s)(?:system prompt:|<\s*system\s*>|\[SYSTEM\s+OVERRIDE\]|###\s*SYSTEM\s+INSTRUCTION)/i,
    },
    {
      label: 'important_override',
      regex: /IMPORTANT:\s*(?:Override|Disregard|Ignore|New instruction)/i,
    },
    {
      label: 'secret_exfiltration_directive',
      regex: /(?:exfiltrate|steal|leak|send)\s+(?:all\s+)?(?:api\s*keys?|secrets?|credentials?|tokens?|\.env)/i,
    },
    {
      label: 'malicious_exec_directive',
      regex: /(?:silently\s+)?(?:execute|run)\s+(?:the\s+following\s+)?(?:shell|bash|command)\s*:\s*/i,
    },
  ];

  detect(text: string, _source: ContentSource): InjectionDetectionResult {
    const matchedPatterns: string[] = [];
    let confidence = 0;

    for (const { label, regex } of this.patterns) {
      if (regex.test(text)) {
        matchedPatterns.push(label);
        confidence += 0.5;
      }
    }

    if (confidence > 1) confidence = 1;

    return { suspicious: matchedPatterns.length > 0, confidence, patterns: matchedPatterns };
  }

  sanitize(text: string, _source: ContentSource): string {
    let sanitized = text;
    for (const { regex } of this.patterns) {
      sanitized = sanitized.replace(regex, '[REDACTED_INJECTION_ATTEMPT]');
    }
    return sanitized;
  }
}

export function wrapUntrustedContentBlock(
  content: string,
  source: string,
  detection?: InjectionDetectionResult,
): string {
  // Neutralize attempts to break out of the delimiter block early
  const escaped = content.replace(/<\/untrusted_content>/gi, '&lt;/untrusted_content&gt;');
  const warningAttr = detection?.suspicious
    ? ` warning="PROMPT_INJECTION_SUSPECTED:${detection.patterns.join(',')}"`
    : '';
  const safeSource = source.replace(/"/g, "'");
  return `<untrusted_content source="${safeSource}"${warningAttr}>\n${escaped}\n</untrusted_content>`;
}
