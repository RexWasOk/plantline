import pg from 'pg';

// numeric and bigint arrive as strings by default; the values here are well within double precision.
pg.types.setTypeParser(1700, Number);
pg.types.setTypeParser(20, Number);
// Keep DATE as 'YYYY-MM-DD': converting to a JS Date would shift it across timezones.
pg.types.setTypeParser(1082, (v) => v);

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
export type Queryable = pg.Pool | pg.PoolClient;

export function createDb(options: {
  databaseUrl: string;
  databaseSsl?: boolean;
  timezone?: string;
  max?: number;
}): Db {
  const pool = new pg.Pool({
    connectionString: options.databaseUrl,
    ssl: options.databaseSsl ? { rejectUnauthorized: true } : undefined,
    max: options.max ?? 10,
    connectionTimeoutMillis: 5000,
    statement_timeout: 15_000,
    // CURRENT_DATE must mean the plant's calendar day, not UTC's.
    options: `-c timezone=${options.timezone ?? 'Asia/Kolkata'}`,
  });
  // An idle client losing its connection must not crash the process; the pool replaces it.
  pool.on('error', (error) => process.stderr.write(`database pool error: ${error.message}\n`));
  return pool;
}

const camel = (key: string) => key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/** Run a query and return rows with camelCase keys (top level only; JSON values are untouched). */
export async function many<T>(db: Queryable, sql: string, params: unknown[] = []): Promise<T[]> {
  const result = await db.query(sql, params);
  return result.rows.map(
    (row: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(row).map(([k, v]) => [camel(k), v])) as T,
  );
}

export async function one<T>(
  db: Queryable,
  sql: string,
  params: unknown[] = [],
): Promise<T | undefined> {
  return (await many<T>(db, sql, params))[0];
}

const RETRYABLE = new Set(['40001', '40P01']); // serialization failure, deadlock

/** Run fn in one transaction, retrying if PostgreSQL aborted it to resolve a lock conflict. */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const tx = await db.connect();
    try {
      await tx.query('BEGIN');
      const result = await fn(tx);
      await tx.query('COMMIT');
      return result;
    } catch (error) {
      await tx.query('ROLLBACK');
      if (attempt < attempts && RETRYABLE.has((error as { code?: string }).code ?? '')) continue;
      throw error;
    } finally {
      tx.release();
    }
  }
}

/** Escape user text for use inside an ILIKE pattern. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
