import { z } from 'zod';
import { TodoItem, ToolResult } from '@yukt/shared';
import { Tool, ToolContext } from '../types.js';

export const TodoItemSchema = z.object({
  id: z.string().min(1),
  content: z.string().min(1),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']),
});

export const TodoInputSchema = z.object({
  action: z.enum(['list', 'set', 'add', 'update', 'clear']).optional().default('set'),
  todos: z.array(TodoItemSchema).optional(),
  id: z.string().optional(),
  content: z.string().optional(),
  status: z.enum(['pending', 'in_progress', 'completed', 'cancelled']).optional(),
});

function formatTodoList(todos: TodoItem[]): string {
  if (todos.length === 0) return 'Todo list is empty.';
  const icons: Record<TodoItem['status'], string> = {
    pending: '[ ]',
    in_progress: '[~]',
    completed: '[x]',
    cancelled: '[-]',
  };
  return todos.map((t) => `${icons[t.status]} (${t.id}) ${t.content}`).join('\n');
}

export const todoTool: Tool = {
  name: 'todo',
  description:
    'Manage structured session task items (actions: list, set, add, update, clear).',
  inputSchema: TodoInputSchema,
  policy: {
    riskLevel: 'safe',
    requiresApproval: false,
    filesystemAccess: false,
    networkAccess: false,
    destructive: false,
    timeoutMs: 5000,
    maxOutputBytes: 64 * 1024,
  },
  async execute(input: unknown, context: ToolContext): Promise<ToolResult> {
    const startTime = Date.now();
    const parsed = TodoInputSchema.parse(input);
    const list: TodoItem[] = context.todos ?? [];
    if (!context.todos) {
      context.todos = list;
    }

    switch (parsed.action) {
      case 'list':
        return {
          success: true,
          output: formatTodoList(list),
          durationMs: Date.now() - startTime,
          metadata: { todos: [...list] },
        };

      case 'clear':
        list.length = 0;
        context.onTodoUpdate?.([]);
        return {
          success: true,
          output: 'Cleared todo list.',
          durationMs: Date.now() - startTime,
          metadata: { todos: [] },
        };

      case 'set': {
        if (!parsed.todos) {
          return {
            success: false,
            output: '',
            error: 'Action "set" requires a "todos" array.',
            durationMs: Date.now() - startTime,
          };
        }
        list.splice(0, list.length, ...parsed.todos);
        context.onTodoUpdate?.([...list]);
        return {
          success: true,
          output: formatTodoList(list),
          durationMs: Date.now() - startTime,
          metadata: { todos: [...list] },
        };
      }

      case 'add': {
        if (!parsed.content) {
          return {
            success: false,
            output: '',
            error: 'Action "add" requires "content".',
            durationMs: Date.now() - startTime,
          };
        }
        const id = parsed.id || `t${list.length + 1}`;
        const existingIdx = list.findIndex((t) => t.id === id);
        const item: TodoItem = {
          id,
          content: parsed.content,
          status: parsed.status ?? 'pending',
        };
        if (existingIdx >= 0) {
          list[existingIdx] = item;
        } else {
          list.push(item);
        }
        context.onTodoUpdate?.([...list]);
        return {
          success: true,
          output: formatTodoList(list),
          durationMs: Date.now() - startTime,
          metadata: { todos: [...list] },
        };
      }

      case 'update': {
        if (!parsed.id) {
          return {
            success: false,
            output: '',
            error: 'Action "update" requires "id".',
            durationMs: Date.now() - startTime,
          };
        }
        const item = list.find((t) => t.id === parsed.id);
        if (!item) {
          return {
            success: false,
            output: '',
            error: `Todo item "${parsed.id}" not found.`,
            durationMs: Date.now() - startTime,
          };
        }
        if (parsed.content !== undefined) item.content = parsed.content;
        if (parsed.status !== undefined) item.status = parsed.status;
        context.onTodoUpdate?.([...list]);
        return {
          success: true,
          output: formatTodoList(list),
          durationMs: Date.now() - startTime,
          metadata: { todos: [...list] },
        };
      }
    }
  },
};
