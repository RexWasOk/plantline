import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError, type Config, type Db, type ErpClient } from '@plantline/core';
import cookieParser from 'cookie-parser';
import express, { type ErrorRequestHandler, type RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import helmet from 'helmet';
import { pino, type Logger } from 'pino';
import { pinoHttp } from 'pino-http';
import { ZodError } from 'zod';
import { mount } from './http';
import { buildRoutes } from './routes';

export function createLogger(level: string): Logger {
  return pino({ level, redact: ['req.headers.cookie', 'res.headers["set-cookie"]'] });
}

/** Browsers cannot add a custom header cross-site without a CORS preflight, which we never allow. */
const csrfGuard: RequestHandler = (req, _res, next) => {
  const safe = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  if (safe || req.get('x-requested-with') === 'plantline') return next();
  next(new AppError(403, 'CSRF', 'Missing X-Requested-With header'));
};

/**
 * Some proxies, Azure App Service among them, report the client as "address:port". Left in place,
 * every new connection would count as a new client and the limits would never apply.
 */
export function withoutPort(address: string): string {
  const bracketed = /^\[(.+)\](?::\d+)?$/.exec(address);
  if (bracketed) return bracketed[1]!;
  const v4 = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(address);
  return v4 ? v4[1]! : address;
}

const limiter = (limit: number, windowMs: number, skipSuccessfulRequests = false) =>
  rateLimit({
    windowMs,
    limit,
    skipSuccessfulRequests,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: (req) => ipKeyGenerator(withoutPort(req.ip ?? '')),
    // The port is stripped above, so the library's raw req.ip check does not apply.
    validate: { ip: false },
    handler: (_req, _res, next) =>
      next(new AppError(429, 'RATE_LIMITED', 'Too many requests. Wait a moment and try again.')),
  });

const errorHandler: ErrorRequestHandler = (error, req, res, _next) => {
  const send = (status: number, code: string, message: string, details?: unknown) =>
    void res.status(status).json({ error: { code, message, details, requestId: req.id } });

  if (error instanceof AppError)
    return send(error.status, error.code, error.message, error.details);
  if (error instanceof ZodError) {
    const fields = error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
    return send(400, 'VALIDATION', 'Please correct the highlighted fields', { fields });
  }
  if (error?.type === 'entity.parse.failed') return send(400, 'BAD_JSON', 'Body is not valid JSON');
  if (error?.type === 'entity.too.large') return send(413, 'TOO_LARGE', 'Request is too large');
  if (error?.code === '23503') return send(422, 'BAD_REFERENCE', 'A referenced record is missing');
  req.log.error({ err: error }, 'unhandled error');
  send(500, 'INTERNAL', 'Something went wrong on our side');
};

export function createApp(options: {
  db: Db;
  config: Config;
  erp: ErpClient;
  logger?: Logger;
  webRoot?: string;
}) {
  const { db, config, erp } = options;
  const logger = options.logger ?? createLogger(config.logLevel);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const given = req.headers['x-request-id'];
        const id = typeof given === 'string' && /^[\w-]{8,64}$/.test(given) ? given : randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === '/health' },
    }),
  );
  app.use(
    helmet({
      contentSecurityPolicy: {
        // Forcing HTTPS would break plain-HTTP local runs.
        directives: { upgradeInsecureRequests: config.cookieSecure ? [] : null },
      },
      strictTransportSecurity: config.cookieSecure,
    }),
  );

  app.get('/health', (_req, res) => void res.json({ status: 'ok' }));
  app.get('/ready', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'ready' });
    } catch {
      res.status(503).json({ status: 'database unavailable' });
    }
  });

  const api = express.Router();
  api.use((_req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    next();
  });
  api.use(limiter(1200, 60_000));
  api.use('/auth/login', limiter(10, 15 * 60_000, true));
  api.use(express.json({ limit: '1mb' }), cookieParser(), csrfGuard);
  mount(api, db, buildRoutes(db, config, erp));
  api.use((_req, _res, next) => next(new AppError(404, 'NOT_FOUND', 'No such endpoint')));
  app.use('/api', api);

  // In production one process serves both the API and the built web app.
  const webRoot = options.webRoot ?? fileURLToPath(new URL('../web', import.meta.url));
  if (existsSync(join(webRoot, 'index.html'))) {
    app.use('/assets', express.static(join(webRoot, 'assets'), { immutable: true, maxAge: '1y' }));
    app.use(express.static(webRoot, { index: false }));
    app.get(/.*/, (_req, res) => {
      res.setHeader('cache-control', 'no-cache');
      res.sendFile(join(webRoot, 'index.html'));
    });
  }

  app.use(errorHandler);
  return app;
}
