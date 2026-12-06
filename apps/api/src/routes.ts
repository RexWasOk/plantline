import * as core from '@plantline/core';
import type { Config, Db, ErpClient } from '@plantline/core';
import * as s from '@plantline/shared';
import { z } from 'zod';
import { route, SESSION_COOKIE, type Route } from './http';
import { openApi } from './openapi';

const idempotencyKey = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,100}$/, 'Idempotency-Key must be 8-100 letters, digits, - or _')
  .optional();

export function buildRoutes(db: Db, config: Config, erp: ErpClient): Route[] {
  const cookie = {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: config.cookieSecure,
    path: '/',
  };

  const routes: Route[] = [
    // ---- session -----------------------------------------------------------
    route({
      method: 'get',
      path: '/meta',
      tag: 'Session',
      summary: 'Public configuration for the sign-in page',
      public: true,
      handler: async () => ({
        demo: config.demo.enabled
          ? {
              password: config.demo.password,
              accounts: (await core.listUsers(db))
                .filter((u) => u.isActive && u.email.endsWith('@plantline.example'))
                // In the order work flows through the business, not alphabetically.
                .sort((a, b) => s.ROLES.indexOf(a.role) - s.ROLES.indexOf(b.role))
                .map((u) => ({ email: u.email, role: u.role })),
            }
          : null,
      }),
    }),
    route({
      method: 'post',
      path: '/auth/login',
      tag: 'Session',
      summary: 'Sign in and receive a session cookie',
      public: true,
      body: s.loginSchema,
      handler: async ({ body, res }) => {
        const { token, user } = await core.login(db, body, config.sessionTtlHours);
        res.cookie(SESSION_COOKIE, token, {
          ...cookie,
          maxAge: config.sessionTtlHours * 3_600_000,
        });
        return user;
      },
    }),
    route({
      method: 'post',
      path: '/auth/logout',
      tag: 'Session',
      summary: 'Revoke the current session',
      handler: async ({ token, res }) => {
        await core.logout(db, token);
        res.clearCookie(SESSION_COOKIE, cookie);
      },
    }),
    route({
      method: 'get',
      path: '/auth/me',
      tag: 'Session',
      summary: 'The signed-in user',
      handler: ({ user }) => user,
    }),
    route({
      method: 'post',
      path: '/auth/password',
      tag: 'Session',
      summary: 'Change your password',
      body: s.passwordChangeSchema,
      handler: ({ user, token, body }) =>
        core.changePassword(db, user, token, body.currentPassword, body.newPassword),
    }),
    route({
      method: 'get',
      path: '/dashboard',
      tag: 'Overview',
      summary: 'Operational KPIs and exceptions',
      handler: () => core.getDashboard(db),
    }),

    // ---- master data -------------------------------------------------------
    route({
      method: 'get',
      path: '/customers',
      tag: 'Master data',
      summary: 'List customers with credit exposure',
      query: s.pageQuerySchema.extend({
        pageSize: z.coerce.number().int().min(1).max(500).default(20),
      }),
      handler: ({ query }) => core.listCustomers(db, query),
    }),
    route({
      method: 'post',
      path: '/customers',
      tag: 'Master data',
      summary: 'Create a customer',
      permission: 'customers:write',
      body: s.customerSchema,
      status: 201,
      handler: ({ user, body }) => core.saveCustomer(db, user, body),
    }),
    route({
      method: 'put',
      path: '/customers/:id',
      tag: 'Master data',
      summary: 'Update a customer',
      permission: 'customers:write',
      body: s.customerSchema,
      handler: ({ user, body, id }) => core.saveCustomer(db, user, body, id),
    }),
    route({
      method: 'get',
      path: '/items',
      tag: 'Inventory',
      summary: 'Items with on-hand, available and projected stock',
      query: s.itemQuerySchema,
      handler: ({ query }) => core.listItems(db, query),
    }),
    route({
      method: 'get',
      path: '/items/:id',
      tag: 'Inventory',
      summary: 'One item with lots, movements and bill of materials',
      handler: ({ id }) => core.getItem(db, id),
    }),
    route({
      method: 'post',
      path: '/items',
      tag: 'Master data',
      summary: 'Create an item',
      permission: 'items:write',
      body: s.itemSchema,
      status: 201,
      handler: ({ user, body }) => core.saveItem(db, user, body),
    }),
    route({
      method: 'put',
      path: '/items/:id',
      tag: 'Master data',
      summary: 'Update an item',
      permission: 'items:write',
      body: s.itemSchema,
      handler: ({ user, body, id }) => core.saveItem(db, user, body, id),
    }),
    route({
      method: 'put',
      path: '/items/:id/bom',
      tag: 'Master data',
      summary: 'Replace the bill of materials',
      permission: 'items:write',
      body: s.bomSchema,
      handler: ({ user, body, id }) => core.setBom(db, user, id, body),
    }),

    // ---- stock -------------------------------------------------------------
    route({
      method: 'get',
      path: '/lots',
      tag: 'Inventory',
      summary: 'Search lots by lot number, supplier lot or SKU',
      query: s.pageQuerySchema,
      handler: ({ query }) => core.searchLots(db, query.q),
    }),
    route({
      method: 'get',
      path: '/lots/:id/trace',
      tag: 'Inventory',
      summary: 'Genealogy of a lot and the shipments a recall would touch',
      handler: ({ id }) => core.traceLot(db, id),
    }),
    route({
      method: 'post',
      path: '/stock/adjustments',
      tag: 'Inventory',
      summary: 'Correct a lot quantity with a reason',
      permission: 'inventory:adjust',
      body: s.adjustmentSchema,
      status: 201,
      handler: ({ user, body }) => core.adjustStock(db, user, body),
    }),
    route({
      method: 'post',
      path: '/stock/opening',
      tag: 'Inventory',
      summary: 'Load existing stock as a new lot',
      permission: 'inventory:adjust',
      body: s.openingStockSchema,
      status: 201,
      handler: ({ user, body }) => core.addOpeningStock(db, user, body),
    }),

    // ---- sales orders ------------------------------------------------------
    route({
      method: 'get',
      path: '/orders',
      tag: 'Sales orders',
      summary: 'List sales orders',
      query: s.orderQuerySchema,
      handler: ({ query }) => core.listOrders(db, query),
    }),
    route({
      method: 'get',
      path: '/orders/:id',
      tag: 'Sales orders',
      summary: 'Order with lines, reservations, shipment, history and ERP status',
      handler: ({ id }) => core.getOrder(db, id),
    }),
    route({
      method: 'post',
      path: '/orders',
      tag: 'Sales orders',
      summary: 'Create a draft order (supports Idempotency-Key)',
      permission: 'orders:write',
      body: s.orderCreateSchema,
      status: 201,
      handler: ({ user, body, req }) =>
        core.createOrder(db, user, body, idempotencyKey.parse(req.get('idempotency-key'))),
    }),
    route({
      method: 'post',
      path: '/orders/import',
      tag: 'Sales orders',
      summary: 'Validate or import draft orders from CSV',
      permission: 'orders:write',
      body: s.importSchema,
      handler: ({ user, body }) => core.importOrders(db, user, body.csv, body.dryRun),
    }),
    route({
      method: 'put',
      path: '/orders/:id',
      tag: 'Sales orders',
      summary: 'Edit a draft order',
      permission: 'orders:write',
      body: s.orderUpdateSchema,
      handler: ({ user, body, id }) => core.updateOrder(db, user, id, body),
    }),
    route({
      method: 'post',
      path: '/orders/:id/confirm',
      tag: 'Sales orders',
      summary: 'Credit check, reserve stock, raise supply for shortages',
      permission: 'orders:write',
      body: s.versionSchema,
      handler: ({ user, body, id }) => core.confirmOrder(db, user, id, body.version),
    }),
    route({
      method: 'post',
      path: '/orders/:id/allocate',
      tag: 'Sales orders',
      summary: 'Retry stock reservation',
      permission: 'orders:allocate',
      body: s.versionSchema,
      handler: ({ user, body, id }) => core.allocate(db, user, id, body.version),
    }),
    route({
      method: 'post',
      path: '/orders/:id/ship',
      tag: 'Sales orders',
      summary: 'Post goods issue and create the shipment',
      permission: 'orders:ship',
      body: s.shipSchema,
      handler: ({ user, body, id }) => core.shipOrder(db, user, id, body),
    }),
    route({
      method: 'post',
      path: '/orders/:id/deliver',
      tag: 'Sales orders',
      summary: 'Confirm proof of delivery',
      permission: 'orders:deliver',
      body: s.deliverSchema,
      handler: ({ user, body, id }) => core.deliverOrder(db, user, id, body),
    }),
    route({
      method: 'post',
      path: '/orders/:id/cancel',
      tag: 'Sales orders',
      summary: 'Cancel and release reservations',
      permission: 'orders:write',
      body: s.versionSchema,
      handler: ({ user, body, id }) => core.cancelOrder(db, user, id, body.version),
    }),

    // ---- production --------------------------------------------------------
    route({
      method: 'get',
      path: '/production',
      tag: 'Production',
      summary: 'List work orders',
      query: s.productionQuerySchema,
      handler: ({ query }) => core.listProduction(db, query),
    }),
    route({
      method: 'get',
      path: '/production/:id',
      tag: 'Production',
      summary: 'Work order with component requirements',
      handler: ({ id }) => core.getProduction(db, id),
    }),
    route({
      method: 'post',
      path: '/production',
      tag: 'Production',
      summary: 'Create a work order',
      permission: 'production:plan',
      body: s.productionCreateSchema,
      status: 201,
      handler: ({ user, body }) => core.createProduction(db, user, body),
    }),
    route({
      method: 'post',
      path: '/production/:id/release',
      tag: 'Production',
      summary: 'Release to the shop floor',
      permission: 'production:execute',
      handler: ({ user, id }) => core.releaseProduction(db, user, id),
    }),
    route({
      method: 'post',
      path: '/production/:id/complete',
      tag: 'Production',
      summary: 'Confirm output and backflush components',
      permission: 'production:execute',
      body: s.productionCompleteSchema,
      handler: ({ user, body, id }) => core.completeProduction(db, user, id, body),
    }),
    route({
      method: 'post',
      path: '/production/:id/cancel',
      tag: 'Production',
      summary: 'Cancel a work order',
      permission: 'production:plan',
      handler: ({ user, id }) => core.cancelProduction(db, user, id),
    }),

    // ---- procurement -------------------------------------------------------
    route({
      method: 'get',
      path: '/requisitions',
      tag: 'Procurement',
      summary: 'List purchase requisitions',
      query: s.requisitionQuerySchema,
      handler: ({ query }) => core.listRequisitions(db, query),
    }),
    route({
      method: 'post',
      path: '/requisitions',
      tag: 'Procurement',
      summary: 'Raise a requisition',
      permission: 'procurement:order',
      body: s.requisitionCreateSchema,
      status: 201,
      handler: ({ user, body }) => core.createRequisition(db, user, body),
    }),
    route({
      method: 'post',
      path: '/requisitions/:id/order',
      tag: 'Procurement',
      summary: 'Mark as ordered from a supplier',
      permission: 'procurement:order',
      body: s.requisitionOrderSchema,
      handler: ({ user, body, id }) => core.orderRequisition(db, user, id, body.supplier),
    }),
    route({
      method: 'post',
      path: '/requisitions/:id/receive',
      tag: 'Procurement',
      summary: 'Post a goods receipt',
      permission: 'procurement:receive',
      body: s.requisitionReceiveSchema,
      handler: ({ user, body, id }) => core.receiveRequisition(db, user, id, body),
    }),
    route({
      method: 'post',
      path: '/requisitions/:id/cancel',
      tag: 'Procurement',
      summary: 'Cancel a requisition',
      permission: 'procurement:order',
      handler: ({ user, id }) => core.cancelRequisition(db, user, id),
    }),

    // ---- planning and integration -----------------------------------------
    route({
      method: 'get',
      path: '/planning/preview',
      tag: 'Planning',
      summary: 'What a planning run would create',
      permission: 'planning:run',
      handler: ({ user }) => core.runPlanning(db, user, { dryRun: true }),
    }),
    route({
      method: 'post',
      path: '/planning/run',
      tag: 'Planning',
      summary: 'Create work orders and requisitions for shortfalls',
      permission: 'planning:run',
      handler: ({ user }) => core.runPlanning(db, user, { dryRun: false }),
    }),
    route({
      method: 'get',
      path: '/jobs',
      tag: 'Integration',
      summary: 'Recent background job runs',
      permission: 'planning:run',
      handler: () => core.recentJobRuns(db),
    }),
    route({
      method: 'get',
      path: '/integration/events',
      tag: 'Integration',
      summary: 'ERP outbox',
      permission: 'integration:manage',
      query: s.outboxQuerySchema,
      handler: ({ query }) => core.listOutbox(db, query),
    }),
    route({
      method: 'post',
      path: '/integration/events/:id/retry',
      tag: 'Integration',
      summary: 'Requeue an unsent event (id is its sequence number)',
      permission: 'integration:manage',
      handler: ({ user, id }) => core.retryOutboxEvent(db, user, id),
    }),
    route({
      method: 'post',
      path: '/integration/dispatch',
      tag: 'Integration',
      summary: 'Send due events to the ERP now',
      permission: 'integration:manage',
      handler: () => core.runJob(db, erp, 'erp-dispatch'),
    }),

    // ---- administration ----------------------------------------------------
    route({
      method: 'get',
      path: '/users',
      tag: 'Administration',
      summary: 'List users',
      permission: 'users:manage',
      handler: () => core.listUsers(db),
    }),
    route({
      method: 'post',
      path: '/users',
      tag: 'Administration',
      summary: 'Create a user',
      permission: 'users:manage',
      body: s.userCreateSchema,
      status: 201,
      handler: ({ user, body }) => core.createUser(db, user, body),
    }),
    route({
      method: 'patch',
      path: '/users/:id',
      tag: 'Administration',
      summary: 'Change role, status or password',
      permission: 'users:manage',
      body: s.userUpdateSchema,
      handler: ({ user, body, id }) => core.updateUser(db, user, id, body),
    }),
    route({
      method: 'get',
      path: '/audit',
      tag: 'Administration',
      summary: 'Audit trail',
      permission: 'audit:read',
      query: s.pageQuerySchema,
      handler: ({ query }) => core.listAudit(db, query),
    }),
  ];

  routes.push(
    route({
      method: 'get',
      path: '/openapi.json',
      tag: 'Meta',
      summary: 'This API description',
      public: true,
      handler: () => openApi(routes),
    }),
  );
  return routes;
}
