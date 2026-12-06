import { createDb } from '../src/db/pool';
import { migrate, resetSchema } from '../src/db/migrate';
import { TEST_DATABASE_URL } from './helpers-env';

export default async function setup() {
  const name = new URL(TEST_DATABASE_URL).pathname.slice(1);
  // The suite wipes this database, so refuse anything that does not look disposable.
  if (!name.endsWith('_test')) throw new Error(`Test database name must end in _test, got ${name}`);
  const db = createDb({ databaseUrl: TEST_DATABASE_URL });
  await resetSchema(db);
  await migrate(db);
  await db.end();
}
