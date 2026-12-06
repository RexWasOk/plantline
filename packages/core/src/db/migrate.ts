import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './pool';

function migrationsDir(): string {
  // Source layout first, then the layout of the bundled build (dist/api/*.js).
  const candidates = ['../../migrations/', '../migrations/'].map((p) =>
    fileURLToPath(new URL(p, import.meta.url)),
  );
  const found = process.env.MIGRATIONS_DIR ?? candidates.find((p) => existsSync(p));
  if (!found) throw new Error('Cannot locate the migrations directory');
  return found;
}

/**
 * Apply pending SQL migrations in filename order, each in its own transaction.
 * An advisory lock makes concurrent starts safe; checksums catch edited history.
 */
export async function migrate(db: Db): Promise<string[]> {
  const dir = migrationsDir();
  const client = await db.connect();
  const applied: string[] = [];
  try {
    await client.query(`SELECT pg_advisory_lock(hashtext('plantline:migrate'))`);
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Map<string, string>(
      (await client.query('SELECT name, checksum FROM schema_migrations')).rows.map((r) => [
        r.name,
        r.checksum,
      ]),
    );
    for (const name of (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()) {
      const sql = (await readFile(join(dir, name), 'utf8')).replace(/\r\n/g, '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = done.get(name);
      if (previous) {
        if (previous !== checksum) {
          throw new Error(`Migration ${name} changed after it was applied. Add a new one instead.`);
        }
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [
          name,
          checksum,
        ]);
        await client.query('COMMIT');
        applied.push(name);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    await client.query(`SELECT pg_advisory_unlock(hashtext('plantline:migrate'))`);
    client.release();
  }
  return applied;
}

/** Drop everything. Only for development and test databases. */
export async function resetSchema(db: Db): Promise<void> {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
}
