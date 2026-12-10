import { SecretDetector } from './secret-detector.js';

export class OutputSafetyFilter {
  constructor(private secretDetector: SecretDetector) {}

  filter(output: string): string {
    return this.secretDetector.redact(output);
  }
}
