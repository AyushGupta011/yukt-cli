import { Database } from '../database.js';

export interface CheckpointRecord {
  id: string;
  sessionId: string;
  gitRef: string;
  filesChanged: string[];
  description: string;
  createdAt: Date;
}

interface CheckpointRow {
  id: string;
  session_id: string;
  git_ref: string;
  files_changed: string;
  description: string;
  created_at: string;
}

export class CheckpointRepository {
  constructor(private db: Database) {}

  create(record: Omit<CheckpointRecord, 'createdAt'>): void {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO checkpoints (id, session_id, git_ref, files_changed, description, created_at)
      VALUES (@id, @sessionId, @gitRef, @filesChanged, @description, @createdAt)
    `);

    stmt.run({
      ...record,
      filesChanged: JSON.stringify(record.filesChanged),
      createdAt: new Date().toISOString(),
    });
  }

  findBySessionId(sessionId: string): CheckpointRecord[] {
    const stmt = this.db.getDb().prepare('SELECT * FROM checkpoints WHERE session_id = ? ORDER BY created_at DESC');
    const rows = stmt.all(sessionId) as CheckpointRow[];

    return rows.map((row) => ({
      id: row.id,
      sessionId: row.session_id,
      gitRef: row.git_ref,
      filesChanged: JSON.parse(row.files_changed) as string[],
      description: row.description,
      createdAt: new Date(row.created_at),
    }));
  }
}
