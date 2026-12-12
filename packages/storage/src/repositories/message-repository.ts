import { Database } from '../database.js';
import { Message, MessageRole, ToolCall } from '@yukt/shared';

interface MessageRow {
  id: string;
  role: string;
  content: string;
  tool_call_id: string | null;
  tool_calls: string | null;
}

export class MessageRepository {
  constructor(private db: Database) {}

  add(sessionId: string, message: Message & { id: string }): void {
    const stmt = this.db.getDb().prepare(`
      INSERT OR REPLACE INTO messages (id, session_id, role, content, tool_call_id, tool_calls, created_at)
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

  replaceSessionMessages(sessionId: string, messages: Array<Message & { id: string }>): void {
    const db = this.db.getDb();
    const tx = db.transaction((items: Array<Message & { id: string }>) => {
      db.prepare('DELETE FROM messages WHERE session_id = ?').run(sessionId);
      const insert = db.prepare(`
        INSERT INTO messages (id, session_id, role, content, tool_call_id, tool_calls, created_at)
        VALUES (@id, @sessionId, @role, @content, @toolCallId, @toolCalls, @createdAt)
      `);
      const now = Date.now();
      items.forEach((message, idx) => {
        insert.run({
          id: message.id,
          sessionId,
          role: message.role,
          content: message.content,
          toolCallId: message.toolCallId || null,
          toolCalls: message.toolCalls ? JSON.stringify(message.toolCalls) : null,
          createdAt: new Date(now + idx).toISOString(),
        });
      });
    });
    tx(messages);
  }

  findBySessionId(sessionId: string): (Message & { id: string })[] {
    const stmt = this.db.getDb().prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY rowid ASC');
    const rows = stmt.all(sessionId) as MessageRow[];

    return rows.map((row) => ({
      id: row.id,
      role: row.role as MessageRole,
      content: row.content,
      toolCallId: row.tool_call_id || undefined,
      toolCalls: row.tool_calls ? (JSON.parse(row.tool_calls) as ToolCall[]) : undefined,
    }));
  }

  deleteBySessionId(sessionId: string): void {
    const stmt = this.db.getDb().prepare('DELETE FROM messages WHERE session_id = ?');
    stmt.run(sessionId);
  }
}
