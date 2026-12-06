import type { Db } from './db/pool';
import type { ErpClient } from './integration/erp-client';
import { dispatchOutbox } from './integration/outbox';
import { SYSTEM } from './services/context';
import { runPlanning } from './services/planning';

export type JobName = 'erp-dispatch' | 'planning' | 'housekeeping';

/** Background work, shared by the Azure Functions timers and the local in-process scheduler. */
export const JOBS: Record<JobName, (db: Db, erp: ErpClient) => Promise<Record<string, unknown>>> = {
  'erp-dispatch': (db, erp) => dispatchOutbox(db, erp),
  planning: async (db) => {
    const created = await runPlanning(db, SYSTEM, { dryRun: false });
    return { created: created.length };
  },
  housekeeping: async (db) => {
    const sessions = await db.query('DELETE FROM sessions WHERE expires_at <= now()');
    const keys = await db.query(
      `DELETE FROM idempotency_keys WHERE created_at < now() - interval '24 hours'`,
    );
    const runs = await db.query(
      `DELETE FROM job_runs WHERE finished_at < now() - interval '30 days'`,
    );
    return { sessions: sessions.rowCount, idempotencyKeys: keys.rowCount, jobRuns: runs.rowCount };
  },
};

export async function runJob(db: Db, erp: ErpClient, name: JobName) {
  const startedAt = new Date();
  const record = async (ok: boolean, summary: Record<string, unknown>) => {
    // An idle dispatcher runs every few seconds; only record runs that did something.
    const idle = ok && name === 'erp-dispatch' && Object.values(summary).every((v) => v === 0);
    if (idle) return;
    await db.query('INSERT INTO job_runs (job, ok, summary, started_at) VALUES ($1,$2,$3,$4)', [
      name,
      ok,
      JSON.stringify(summary),
      startedAt,
    ]);
  };
  try {
    const summary = await JOBS[name](db, erp);
    await record(true, summary);
    return summary;
  } catch (error) {
    await record(false, { error: (error as Error).message });
    throw error;
  }
}
