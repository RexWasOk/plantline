import { z } from 'zod';

const flag = z
  .enum(['true', 'false'])
  .default('false')
  .transform((v) => v === 'true');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  DATABASE_SSL: flag,
  PLANT_TIMEZONE: z
    .string()
    .regex(/^[A-Za-z0-9_+\-/]+$/)
    .default('Asia/Kolkata'),
  SESSION_TTL_HOURS: z.coerce.number().positive().default(12),
  COOKIE_SECURE: flag,
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'silent']).default('info'),
  JOBS_MODE: z.enum(['inprocess', 'off']).default('off'),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  ERP_BASE_URL: z.url().default('http://localhost:4000'),
  ERP_API_KEY: z.string().default('local-erp-key'),
  ERP_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
  DEMO_MODE: flag,
  DEMO_PASSWORD: z.string().min(10).default('Plantline-Demo-1'),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
    throw new Error(`Invalid configuration\n  ${problems.join('\n  ')}`);
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    databaseSsl: e.DATABASE_SSL,
    timezone: e.PLANT_TIMEZONE,
    sessionTtlHours: e.SESSION_TTL_HOURS,
    cookieSecure: e.COOKIE_SECURE,
    logLevel: e.LOG_LEVEL,
    jobsMode: e.JOBS_MODE,
    trustProxy: e.TRUST_PROXY,
    erp: { baseUrl: e.ERP_BASE_URL, apiKey: e.ERP_API_KEY, timeoutMs: e.ERP_TIMEOUT_MS },
    demo: { enabled: e.DEMO_MODE, password: e.DEMO_PASSWORD },
  };
}
export type Config = ReturnType<typeof loadConfig>;
