import DatabaseDriver from 'better-sqlite3';
import { SCHEMA_SQL } from './schema.sql.js';

export class Database {
  private db: DatabaseDriver.Database;

  constructor(dbPath: string) {
    this.db = new DatabaseDriver(dbPath);
  }

  initialize(): void {
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.exec(SCHEMA_SQL);
    this.ensureColumn('model_usage', 'cost_usd', 'REAL');
    this.ensureColumn('model_usage', 'cost_known', 'INT DEFAULT 1');
    this.ensureColumn('agent_runs', 'steps', 'INT DEFAULT 0');
    this.ensureColumn('agent_runs', 'cost_usd', 'REAL');
  }

  private ensureColumn(table: string, column: string, definition: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  close(): void {
    this.db.close();
  }

  getDb(): DatabaseDriver.Database {
    return this.db;
  }
}
