import fs from 'fs-extra';
import { getCredentialsPath } from './paths.js';

export interface CredentialStore {
  get(provider: string): string | undefined;
  getRaw?(provider: string): string | undefined;
  set(provider: string, apiKey: string): void;
  delete(provider: string): void;
  list(): string[];
}

const ENV_REF_REGEX = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/;

export function isEnvVarReference(value: string): boolean {
  return ENV_REF_REGEX.test(value.trim());
}

export function resolveSecretValue(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = ENV_REF_REGEX.exec(value.trim());
  if (match && match[1]) {
    return process.env[match[1]];
  }
  return value;
}

export class FileCredentialStore implements CredentialStore {
  private data: Record<string, string> = {};
  private path: string;

  constructor(configDir?: string) {
    this.path = getCredentialsPath(configDir);
    this.load();
  }

  getFilePath(): string {
    return this.path;
  }

  private load(): void {
    if (fs.existsSync(this.path)) {
      try {
        const raw = fs.readFileSync(this.path, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          this.data = parsed as Record<string, string>;
        }
      } catch {
        this.data = {};
      }
    }
  }

  private save(): void {
    fs.ensureFileSync(this.path);
    fs.writeFileSync(this.path, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    try {
      fs.chmodSync(this.path, 0o600);
    } catch {
      // Best-effort POSIX 0600 (Windows relies on user-profile ACLs)
    }
  }

  /** Returns the resolved secret (expanding `${ENV_VAR}` references at runtime). */
  get(provider: string): string | undefined {
    return resolveSecretValue(this.data[provider]);
  }

  /** Returns the raw stored value (e.g. `${GROQ_API_KEY}` without expanding). */
  getRaw(provider: string): string | undefined {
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
