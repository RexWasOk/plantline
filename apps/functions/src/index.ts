// Serverless background work on Azure Functions (Node v4 programming model).
// The same job code runs in-process during local development.
import { app, type InvocationContext } from '@azure/functions';
import { createDb, HttpErpClient, loadConfig, runJob, type JobName } from '@plantline/core';

let runtime: { db: ReturnType<typeof createDb>; erp: HttpErpClient } | undefined;

/** Create the pool on first use and reuse it across warm invocations. */
function getRuntime() {
  if (!runtime) {
    const config = loadConfig();
    runtime = { db: createDb({ ...config, max: 3 }), erp: new HttpErpClient(config.erp) };
  }
  return runtime;
}

export async function execute(name: JobName, context: Pick<InvocationContext, 'log'>) {
  const { db, erp } = getRuntime();
  const summary = await runJob(db, erp, name);
  context.log(`${name}: ${JSON.stringify(summary)}`);
}

// NCRONTAB with seconds, evaluated in UTC.
export const SCHEDULES: Record<JobName, string> = {
  'erp-dispatch': '*/30 * * * * *',
  planning: '0 30 0 * * *', // 06:00 IST, before the morning shift
  housekeeping: '0 15 * * * *',
};

for (const [name, schedule] of Object.entries(SCHEDULES) as [JobName, string][]) {
  app.timer(name, { schedule, handler: (_timer, context) => execute(name, context) });
}
