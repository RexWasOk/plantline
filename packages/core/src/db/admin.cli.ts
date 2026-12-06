// Create the first administrator on a fresh, non-demo installation.
//   ADMIN_EMAIL=you@company.com ADMIN_PASSWORD='...' npm run db:create-admin
import { userCreateSchema } from '@plantline/shared';
import { loadConfig } from '../config';
import { createUser } from '../services/auth';
import { SYSTEM } from '../services/context';
import { createDb } from './pool';

const input = userCreateSchema.safeParse({
  email: process.env.ADMIN_EMAIL,
  name: process.env.ADMIN_NAME ?? 'Administrator',
  role: 'admin',
  password: process.env.ADMIN_PASSWORD,
});
if (!input.success) {
  console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD (10+ characters with a letter and a digit).');
  process.exit(1);
}
const db = createDb(loadConfig());
const user = await createUser(db, SYSTEM, input.data);
console.log(`Created administrator ${user.email}`);
await db.end();
