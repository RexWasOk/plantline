import { createUser, HttpErpClient, loadConfig } from '@plantline/core';
import { can, type Role } from '@plantline/shared';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  day,
  fixtures,
  PASSWORD,
  testDb,
  type Fixtures,
} from '../../../packages/core/test/helpers';
import { TEST_DATABASE_URL } from '../../../packages/core/test/helpers-env';
import { createApp } from '../src/app';
import { buildRoutes } from '../src/routes';

const db = testDb();
const config = loadConfig({
  DATABASE_URL: TEST_DATABASE_URL,
  NODE_ENV: 'test',
  LOG_LEVEL: 'silent',
});
const app = createApp({ db, config, erp: new HttpErpClient(config.erp), webRoot: '/nonexistent' });
const CSRF = ['x-requested-with', 'plantline'] as const;
let f: Fixtures;

beforeAll(async () => {
  f = await fixtures(db);
  for (const role of ['sales', 'viewer'] as Role[]) {
    await createUser(db, f.admin, {
      email: `${role}@test.example`,
      name: role,
      role,
      password: PASSWORD,
    });
  }
});
afterAll(() => db.end());

async function signedIn(role: string) {
  const agent = request.agent(app);
  await agent
    .post('/api/auth/login')
    .set(...CSRF)
    .send({ email: `${role}@test.example`, password: PASSWORD })
    .expect(200);
  return agent;
}

const orderBody = async () => ({
  customerId: f.customer.id,
  requestedDate: await day(db, 5),
  lines: [{ itemId: f.product.id, qty: 2 }],
});

describe('platform', () => {
  it('reports liveness and readiness', async () => {
    await request(app).get('/health').expect(200, { status: 'ok' });
    await request(app).get('/ready').expect(200);
  });

  it('sends security headers and a request id', async () => {
    const res = await request(app).get('/api/meta');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.body).toEqual({ demo: null });
  });

  it('describes itself as OpenAPI', async () => {
    const { body } = await request(app).get('/api/openapi.json').expect(200);
    expect(body.openapi).toBe('3.0.3');
    expect(body.paths['/api/orders/{id}/confirm'].post.requestBody).toBeDefined();
    expect(Object.keys(body.paths).length).toBeGreaterThan(30);
  });

  it('answers unknown routes and broken JSON cleanly', async () => {
    const admin = await signedIn('admin');
    await admin.get('/api/nope').expect(404);
    await admin.get('/api/orders/abc').expect(404);
    await admin.get('/api/orders/999999').expect(404);
    const res = await admin
      .post('/api/orders')
      .set(...CSRF)
      .set('content-type', 'application/json')
      .send('{')
      .expect(400);
    expect(res.body.error.code).toBe('BAD_JSON');
  });
});

describe('security', () => {
  it('requires a session', async () => {
    await request(app).get('/api/orders').expect(401);
    await request(app).get('/api/orders').set('cookie', 'pl_session=forged').expect(401);
  });

  it('sets an HttpOnly, SameSite cookie and never returns the password hash', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set(...CSRF)
      .send({ email: 'admin@test.example', password: PASSWORD })
      .expect(200);
    expect(res.headers['set-cookie']?.[0]).toMatch(/HttpOnly.*SameSite=Lax/i);
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const attempt = (email: string) =>
      request(app)
        .post('/api/auth/login')
        .set(...CSRF)
        .send({ email, password: 'wrong-password-1' })
        .expect(401);
    const [a, b] = [await attempt('admin@test.example'), await attempt('ghost@test.example')];
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  it('blocks writes without the anti-CSRF header', async () => {
    const admin = await signedIn('admin');
    const res = await admin.post('/api/orders').send({}).expect(403);
    expect(res.body.error.code).toBe('CSRF');
  });

  it('enforces roles on the server', async () => {
    const viewer = await signedIn('viewer');
    await viewer.get('/api/orders').expect(200);
    await viewer
      .post('/api/orders')
      .set(...CSRF)
      .send(await orderBody())
      .expect(403);
    await viewer.get('/api/users').expect(403);
    await viewer.get('/api/audit').expect(403);
  });

  it('revokes sessions on sign-out and when a user is disabled', async () => {
    const admin = await signedIn('admin');
    const viewer = await signedIn('viewer');
    const { body: users } = await admin.get('/api/users').expect(200);
    const id = users.find((u: { role: string }) => u.role === 'viewer').id;
    const patch = (body: object) =>
      admin
        .patch(`/api/users/${id}`)
        .set(...CSRF)
        .send(body)
        .expect(200);
    await patch({ isActive: false });
    await viewer.get('/api/auth/me').expect(401);
    await patch({ isActive: true });

    await admin
      .post('/api/auth/logout')
      .set(...CSRF)
      .expect(204);
    await admin.get('/api/auth/me').expect(401);
  });

  it('stops administrators locking themselves out', async () => {
    const admin = await signedIn('admin');
    const res = await admin
      .patch(`/api/users/${f.admin.id}`)
      .set(...CSRF)
      .send({ isActive: false })
      .expect(422);
    expect(res.body.error.code).toBe('SELF_LOCKOUT');
  });

  it('treats search text as data, not SQL', async () => {
    const admin = await signedIn('admin');
    const { body } = await admin
      .get('/api/orders')
      .query({ q: "%' OR 1=1; DROP TABLE users; --" })
      .expect(200);
    expect(body.total).toBe(0);
  });
});

describe('orders API', () => {
  it('validates input with field-level messages', async () => {
    const sales = await signedIn('sales');
    const res = await sales
      .post('/api/orders')
      .set(...CSRF)
      .send({ customerId: f.customer.id, requestedDate: 'soon', lines: [] })
      .expect(400);
    const paths = res.body.error.details.fields.map((x: { path: string }) => x.path);
    expect(paths).toEqual(expect.arrayContaining(['requestedDate', 'lines']));
  });

  it('creates once per idempotency key, confirms, and reports conflicts', async () => {
    const sales = await signedIn('sales');
    const body = await orderBody();
    const create = () =>
      sales
        .post('/api/orders')
        .set(...CSRF)
        .set('idempotency-key', 'api-key-0001')
        .send(body)
        .expect(201);
    const first = await create();
    expect((await create()).body.id).toBe(first.body.id);

    const confirm = () =>
      sales
        .post(`/api/orders/${first.body.id}/confirm`)
        .set(...CSRF)
        .send({ version: first.body.version });
    await confirm().expect(200);
    const stale = await confirm().expect(409);
    expect(stale.body.error.code).toBe('STALE_VERSION');

    const list = await sales.get('/api/orders').query({ status: 'confirmed' }).expect(200);
    expect(list.body).toMatchObject({ total: 1, page: 1 });
  });
});

describe('authorisation matrix', () => {
  // Generated from the route table, so a new endpoint is covered the moment it is declared.
  const routes = buildRoutes(db, config, new HttpErpClient(config.erp));
  const url = (path: string) => `/api${path.replace(':id', '1')}`;

  it('refuses anonymous callers on every non-public route', async () => {
    for (const r of routes.filter((x) => !x.public)) {
      const anonymous = request(app);
      const res = await anonymous[r.method](url(r.path))
        .set(...CSRF)
        .send({});
      expect(res.status, `${r.method} ${r.path}`).toBe(401);
    }
  });

  it('allows exactly the roles that hold each permission', async () => {
    for (const role of ['admin', 'sales', 'viewer'] as const) {
      const agent = await signedIn(role);
      for (const r of routes.filter((x) => x.permission)) {
        // Invalid input on purpose: an allowed caller gets past authorisation, then fails validation
        // or finds nothing, so the matrix changes no data.
        const res = await agent[r.method](url(r.path.replace(':id', '999999'))).set(...CSRF);
        const label = `${role} ${r.method} ${r.path} -> ${res.status}`;
        if (can(role, r.permission!)) expect(res.status, label).not.toBe(403);
        else expect(res.status, label).toBe(403);
      }
    }
  });
});
