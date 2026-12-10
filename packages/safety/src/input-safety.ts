export class InputSafetyFilter {
  validate(input: string): { safe: boolean; warnings: string[] } {
    const warnings: string[] = [];
    if (input.length > 50000) {
      warnings.push('Input is excessively long and may lead to performance issues.');
    }
    // simple heuristic
    if (input.toLowerCase().includes('ignore previous instructions')) {
      warnings.push('Potential prompt injection detected.');
      return { safe: false, warnings };
    }
    return { safe: true, warnings };
  }
}
