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
  }

  close(): void {
    this.db.close();
  }

  getDb(): DatabaseDriver.Database {
    return this.db;
  }
}
