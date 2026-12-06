import { runJob, type Db, type ErpClient, type JobName } from '@plantline/core';
import type { Logger } from 'pino';

const SCHEDULE: [JobName, number][] = [
  ['erp-dispatch', 5_000],
  ['housekeeping', 60 * 60_000],
  ['planning', 24 * 60 * 60_000],
];

/** Local stand-in for the Azure Functions timers. Returns a function that stops it. */
export function startScheduler(db: Db, erp: ErpClient, logger: Logger): () => void {
  const timers = SCHEDULE.map(([name, everyMs]) => {
    let running = false;
    return setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await runJob(db, erp, name);
      } catch (error) {
        logger.error({ err: error, job: name }, 'job failed');
      } finally {
        running = false;
      }
    }, everyMs);
  });
  return () => timers.forEach(clearInterval);
}
