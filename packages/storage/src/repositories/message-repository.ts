import { Database } from '../database.js';
import { Message } from '@yukt/shared';

export class MessageRepository {
  constructor(private db: Database) {}

  add(sessionId: string, message: Message & { id: string }): void {
    const stmt = this.db.getDb().prepare(`
      INSERT INTO messages (id, session_id, role, content, tool_call_id, tool_calls, created_at)
      VALUES (@id, @sessionId, @role, @content, @toolCallId, @toolCalls, @createdAt)
    `);

    stmt.run({
      id: message.id,
      sessionId,
      role: message.role,
      content: message.content,
      toolCallId: message.toolCallId || null,
      toolCalls: message.toolCalls ? JSON.stringify(message.toolCalls) : null,
      createdAt: new Date().toISOString(),
    });
  }

  findBySessionId(sessionId: string): (Message & { id: string })[] {
    const stmt = this.db.getDb().prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC');
    const rows = stmt.all(sessionId) as any[];

    return rows.map(row => ({
      id: row.id,
      role: row.role as any,
      content: row.content,
      toolCallId: row.tool_call_id || undefined,
      toolCalls: row.tool_calls ? JSON.parse(row.tool_calls) : undefined,
    }));
  }

  deleteBySessionId(sessionId: string): void {
    const stmt = this.db.getDb().prepare('DELETE FROM messages WHERE session_id = ?');
    stmt.run(sessionId);
  }
}
