import { createDb, HttpErpClient, loadConfig, migrate, seed } from '@plantline/core';
import { createApp, createLogger } from './app';
import { startScheduler } from './scheduler';

const config = loadConfig();
const logger = createLogger(config.logLevel);
const db = createDb(config);

// Migrations are guarded by an advisory lock, so several instances may start at once.
const applied = await migrate(db);
if (applied.length) logger.info({ applied }, 'migrations applied');
if (config.demo.enabled && (await seed(db, config.demo.password))) logger.info('demo data created');

const erp = new HttpErpClient(config.erp);
const server = createApp({ db, config, erp, logger }).listen(config.port, () =>
  logger.info(`Plantline listening on port ${config.port}`),
);
const stopScheduler = config.jobsMode === 'inprocess' ? startScheduler(db, erp, logger) : () => {};

function shutdown(signal: string) {
  logger.info({ signal }, 'shutting down');
  stopScheduler();
  server.close(() => void db.end().then(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
