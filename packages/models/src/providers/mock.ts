import { ToolCall } from '@yukt/shared';
import { FakeModel } from './fake.js';

export interface MockResponseTemplate {
  content?: string;
  toolCalls?: ToolCall[];
}

/**
 * Backwards-compatible wrapper around {@link FakeModel}.
 */
export class MockProvider extends FakeModel {
  constructor(responses: MockResponseTemplate[] = []) {
    super({
      id: 'mock',
      name: 'Mock Provider',
      modelId: 'mock-model',
      responses,
    });
  }
}
