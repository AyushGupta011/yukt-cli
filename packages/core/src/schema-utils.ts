import type { ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';

/**
 * Converts a Zod schema to a plain JSON Schema object suitable for LLM tool definitions.
 */
export function zodSchemaToJsonSchema(schema: ZodTypeAny): Record<string, unknown> {
  try {
    const converted = zodToJsonSchema(schema, {
      $refStrategy: 'none',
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
