import { loadConfig } from '../config';
import { createDb } from './pool';
import { seed } from './seed';

const config = loadConfig();
const db = createDb(config);
const created = await seed(db, config.demo.password);
console.log(created ? 'Demo data created.' : 'Database already has users; nothing changed.');
await db.end();
