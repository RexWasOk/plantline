import { loadConfig } from '../config';
import { migrate } from './migrate';
import { createDb } from './pool';

const db = createDb(loadConfig());
const applied = await migrate(db);
console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Database is up to date.');
await db.end();
