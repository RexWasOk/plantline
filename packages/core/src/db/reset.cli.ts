import { loadConfig } from '../config';
import { migrate, resetSchema } from './migrate';
import { createDb } from './pool';
import { seed } from './seed';

const config = loadConfig();
if (config.nodeEnv === 'production') throw new Error('Refusing to reset a production database.');
const db = createDb(config);
await resetSchema(db);
await migrate(db);
await seed(db, config.demo.password);
console.log('Database reset and seeded with demo data.');
await db.end();
