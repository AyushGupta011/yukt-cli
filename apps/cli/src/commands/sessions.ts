import fs from 'fs';
import { getSessionsDbPath } from '@yukt/config';
import { Database, SessionListItem, SessionRepository } from '@yukt/storage';

export interface SessionsCommandOptions {
  limit?: number;
  json?: boolean;
  configDir?: string;
}

export function listStoredSessions(limit = 20, configDir?: string): SessionListItem[] {
  const dbPath = getSessionsDbPath(configDir);
  if (!fs.existsSync(dbPath)) {
    return [];
  }
  const db = new Database(dbPath);
  try {
    db.initialize();
    const repo = new SessionRepository(db);
    return repo.findRecentWithStats(limit);
  } finally {
    db.close();
  }
}

export async function runSessionsCommand(options: SessionsCommandOptions): Promise<void> {
  const sessions = listStoredSessions(options.limit ?? 20, options.configDir);
  if (options.json) {
    console.log(JSON.stringify(sessions, null, 2));
    return;
  }

  if (sessions.length === 0) {
    console.log('No saved sessions found.');
    return;
  }

  console.log('SESSION ID                            STATUS      MODEL                      MSGS  COST($)   WORKSPACE');
  for (const s of sessions) {
    console.log(
      `${s.id.padEnd(37)} ${s.status.padEnd(11)} ${s.model.padEnd(26)} ${String(s.messageCount).padEnd(5)} ${s.costUsd.toFixed(4).padEnd(9)} ${s.workspace}`,
    );
  }
}
