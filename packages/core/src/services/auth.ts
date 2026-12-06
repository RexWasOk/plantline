import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import type { LoginInput, User, UserCreateInput, UserUpdateInput } from '@plantline/shared';
import { many, one, withTx, type Db, type Queryable } from '../db/pool';
import { AppError, conflict, isUniqueViolation, notFound, rejected } from '../errors';
import { audit, type Actor } from './context';

const ROUNDS = 10;
// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', ROUNDS);
const USER = 'u.id, u.email, u.name, u.role, u.is_active';

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export const hashPassword = (password: string) => bcrypt.hash(password, ROUNDS);

export async function login(db: Db, input: LoginInput, ttlHours: number) {
  const row = await one<User & { passwordHash: string }>(
    db,
    `SELECT ${USER}, u.password_hash FROM users u WHERE lower(u.email) = $1`,
    [input.email],
  );
  const matches = await bcrypt.compare(input.password, row?.passwordHash ?? DUMMY_HASH);
  if (!row || !matches || !row.isActive) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  }
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     VALUES ($1, $2, now() + make_interval(secs => $3))`,
    [hashToken(token), row.id, Math.round(ttlHours * 3600)],
  );
  await audit(db, row, 'auth.login', 'user', row.id);
  const { passwordHash: _, ...user } = row;
  return { token, user };
}

export async function authenticate(db: Queryable, token: string): Promise<User | undefined> {
  return one<User>(
    db,
    `SELECT ${USER} FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now() AND u.is_active`,
    [hashToken(token)],
  );
}

export async function logout(db: Queryable, token: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

/** Change your own password and sign out every other session. */
export async function changePassword(
  db: Db,
  actor: User,
  currentToken: string,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  const row = await one<{ passwordHash: string }>(
    db,
    'SELECT password_hash FROM users WHERE id = $1',
    [actor.id],
  );
  if (!row || !(await bcrypt.compare(currentPassword, row.passwordHash))) {
    throw rejected('WRONG_PASSWORD', 'The current password is incorrect');
  }
  const hash = await hashPassword(newPassword);
  await withTx(db, async (tx) => {
    await tx.query('UPDATE users SET password_hash = $1 WHERE id = $2', [hash, actor.id]);
    await tx.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [
      actor.id,
      hashToken(currentToken),
    ]);
    await audit(tx, actor, 'user.password_changed', 'user', actor.id);
  });
}

export function listUsers(db: Queryable): Promise<User[]> {
  return many<User>(db, `SELECT ${USER} FROM users u ORDER BY u.name`);
}

export async function createUser(db: Db, actor: Actor, input: UserCreateInput): Promise<User> {
  const hash = await hashPassword(input.password);
  try {
    return await withTx(db, async (tx) => {
      const user = await one<User>(
        tx,
        `INSERT INTO users AS u (email, name, role, password_hash) VALUES ($1, $2, $3, $4)
         RETURNING ${USER}`,
        [input.email, input.name, input.role, hash],
      );
      await audit(tx, actor, 'user.created', 'user', user!.id, { role: input.role });
      return user!;
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw conflict('EMAIL_TAKEN', 'That email already has an account');
    throw error;
  }
}

export async function updateUser(
  db: Db,
  actor: Actor,
  id: number,
  input: UserUpdateInput,
): Promise<User> {
  // Stops an administrator from locking everyone out, themselves included.
  if (id === actor.id && (input.isActive === false || (input.role && input.role !== actor.role))) {
    throw rejected('SELF_LOCKOUT', 'You cannot deactivate yourself or change your own role');
  }
  const hash = input.password ? await hashPassword(input.password) : null;
  return withTx(db, async (tx) => {
    const user = await one<User>(
      tx,
      `UPDATE users AS u SET name = COALESCE($2, name), role = COALESCE($3, role),
         is_active = COALESCE($4, is_active), password_hash = COALESCE($5, password_hash)
       WHERE id = $1 RETURNING ${USER}`,
      [id, input.name ?? null, input.role ?? null, input.isActive ?? null, hash],
    );
    if (!user) throw notFound('User');
    if (input.role || input.isActive === false || hash) {
      if (id !== actor.id) await tx.query('DELETE FROM sessions WHERE user_id = $1', [id]);
    }
    await audit(tx, actor, 'user.updated', 'user', id, {
      role: input.role,
      isActive: input.isActive,
      passwordReset: Boolean(hash),
    });
    return user;
  });
}
