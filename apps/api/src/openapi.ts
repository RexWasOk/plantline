import { z } from 'zod';
import type { Route } from './http';

const schemaOf = (schema: z.ZodType) =>
  z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'openapi-3.0' });

export function openApi(routes: Route[]) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const path = `/api${r.path.replace(/:(\w+)/g, '{$1}')}`;
    const query = r.query
      ? (schemaOf(r.query) as { properties?: Record<string, unknown> }).properties
      : undefined;
    paths[path] ??= {};
    paths[path][r.method] = {
      tags: [r.tag],
      summary: r.summary,
      ...(r.permission ? { description: `Requires permission \`${r.permission}\`.` } : {}),
      ...(r.public ? { security: [] } : {}),
      parameters: [
        ...(path.includes('{id}')
          ? [{ name: 'id', in: 'path', required: true, schema: { type: 'integer' } }]
          : []),
        ...Object.entries(query ?? {}).map(([name, schema]) => ({ name, in: 'query', schema })),
      ],
      ...(r.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: schemaOf(r.body) } },
            },
          }
        : {}),
      responses: {
        [r.status ?? 200]: { description: 'Success' },
        default: { description: 'Error: `{ error: { code, message, details? } }`' },
      },
    };
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'Plantline API',
      version: '1.0.0',
      description:
        'Cookie-session API. Every non-GET request must send `X-Requested-With: plantline`.',
    },
    components: {
      securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'pl_session' } },
    },
    security: [{ session: [] }],
    paths,
  };
}
