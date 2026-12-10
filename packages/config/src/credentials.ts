import fs from 'fs-extra';
import { getCredentialsPath } from './paths.js';

export interface CredentialStore {
  get(provider: string): string | undefined;
  set(provider: string, apiKey: string): void;
  delete(provider: string): void;
  list(): string[];
}

export class FileCredentialStore implements CredentialStore {
  private data: Record<string, string> = {};
  private path: string;

  constructor(configDir?: string) {
    this.path = getCredentialsPath(configDir);
    this.load();
  }

  private load(): void {
    if (fs.existsSync(this.path)) {
      try {
        const raw = fs.readFileSync(this.path, 'utf8');
        this.data = JSON.parse(raw);
      } catch (_err) {
        this.data = {};
      }
    }
  }

  private save(): void {
    fs.ensureFileSync(this.path);
    fs.writeFileSync(this.path, JSON.stringify(this.data, null, 2), { mode: 0o600 });
  }

  get(provider: string): string | undefined {
    return this.data[provider];
  }

  set(provider: string, apiKey: string): void {
    this.data[provider] = apiKey;
    this.save();
  }

  delete(provider: string): void {
    delete this.data[provider];
    this.save();
  }

  list(): string[] {
    return Object.keys(this.data);
  }
}
