// A tiny typed route registry: one declaration drives routing, validation, authorisation and the
// OpenAPI document, so the four cannot drift apart.
import type { Db } from '@plantline/core';
import { AppError, authenticate, notFound } from '@plantline/core';
import { can, type Permission, type User } from '@plantline/shared';
import type { Request, Response, Router } from 'express';
import type { z } from 'zod';

export const SESSION_COOKIE = 'pl_session';

export interface Route {
  method: 'get' | 'post' | 'put' | 'patch';
  path: string;
  summary: string;
  tag: string;
  /** No session needed. */
  public?: boolean;
  /** Signed-in users need this permission; omit for read access. */
  permission?: Permission;
  query?: z.ZodType;
  body?: z.ZodType;
  status?: number;
  handler: (context: Context<never, never>) => unknown;
}

export interface Context<B, Q> {
  user: User;
  token: string;
  body: B;
  query: Q;
  /** The numeric `:id` path parameter. */
  id: number;
  req: Request;
  res: Response;
}

type Output<S> = S extends z.ZodType ? z.output<S> : undefined;

/** Declare a route with body and query types inferred from its schemas. */
export function route<B extends z.ZodType | undefined, Q extends z.ZodType | undefined>(
  definition: Omit<Route, 'handler' | 'body' | 'query'> & {
    body?: B;
    query?: Q;
    handler: (context: Context<Output<B>, Output<Q>>) => unknown;
  },
): Route {
  return definition as unknown as Route;
}

function parseId(raw: unknown): number {
  const id = Number(raw);
  if (!/^\d{1,9}$/.test(String(raw)) || id < 1) throw notFound('Record');
  return id;
}

export function mount(router: Router, db: Db, routes: Route[]): void {
  for (const r of routes) {
    router[r.method](r.path, async (req, res) => {
      const token: string = req.cookies?.[SESSION_COOKIE] ?? '';
      let user: User | undefined;
      if (!r.public) {
        user = token ? await authenticate(db, token) : undefined;
        if (!user) throw new AppError(401, 'UNAUTHENTICATED', 'Please sign in');
        if (r.permission && !can(user.role, r.permission)) {
          throw new AppError(403, 'FORBIDDEN', 'Your role does not allow this action');
        }
      }
      const context = {
        user: user as User,
        token,
        id: r.path.includes(':id') ? parseId(req.params.id) : 0,
        body: r.body ? r.body.parse(req.body ?? {}) : undefined,
        query: r.query ? r.query.parse(req.query) : undefined,
        req,
        res,
      };
      const result = await r.handler(context as Context<never, never>);
      if (result === undefined) res.status(204).end();
      else res.status(r.status ?? 200).json(result);
    });
  }
}
