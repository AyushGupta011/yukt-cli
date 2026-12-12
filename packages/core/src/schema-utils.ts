import { z } from 'zod';

/**
 * Converts a Zod schema to a plain JSON Schema object suitable for LLM tool definitions.
 */
export function zodSchemaToJsonSchema(schema: z.ZodType): Record<string, unknown> {
  try {
    const converted = z.toJSONSchema(schema, {
      io: 'input',
      unrepresentable: 'any',
    }) as Record<string, unknown>;
    const { $schema: _ignored, ...rest } = converted;
    if (!rest.type && !rest.anyOf && !rest.oneOf && !rest.allOf) {
      return { type: 'object', properties: {}, ...rest };
    }
    return rest;
  } catch {
    return { type: 'object', properties: {} };
  }
}
