# Plantline

Order-to-delivery operations for a manufacturer: sales orders, lot-tracked inventory, production,
material planning, recall traceability and ERP synchronisation.

Built with TypeScript end to end: Node.js and Express, React, PostgreSQL, and Azure (App Service,
Functions, Key Vault). The demo data describes a fictional ink and coatings maker.

![Dashboard](docs/screenshots/dashboard.png)

## Quick start

You need [Docker Desktop](https://www.docker.com/products/docker-desktop) and Git.

```bash
git clone https://github.com/RexWasOk/plantline.git
cd plantline
docker compose up --build
```

Open <http://localhost:3000> and click a demo role (Admin, Sales, Planner, Warehouse or Viewer).
The first build takes a few minutes. The demo data describes a fictional ink and coatings maker.
Stop it with `Ctrl+C`, then `docker compose down`.

No Docker? See [Run it](#run-it) for the Node and PostgreSQL route.

## The problem it solves

In a small or mid-sized plant, sales, warehouse and production often work from separate
spreadsheets, and someone retypes the results into the ERP. Stock gets promised twice, shortages
surface on the dispatch day, and a supplier recall means days of searching. Plantline gives those
departments one workflow and sends the ERP what happened.

## What it does

| Area              | Behaviour                                                                       |
| ----------------- | ------------------------------------------------------------------------------- |
| Order to delivery | Draft, confirm (credit check), reserve stock, ship, proof of delivery           |
| Inventory         | Append-only stock ledger, lots with expiry, first-expired-first-out reservation |
| Make or buy       | A shortage on confirmation raises a work order or a purchase requisition        |
| Production        | Bills of materials, release, completion with automatic component consumption    |
| Planning (MRP)    | Multi-level shortfall calculation with a preview that matches the real run      |
| Traceability      | From a supplier batch to every customer shipment that contains it               |
| ERP integration   | Transactional outbox, ordered delivery, retries, idempotency; SAP-style mock    |
| Automation        | CSV order import with row-level errors, scheduled planning and dispatch         |
| Control           | Five roles, server-side permission checks, audit trail                          |
| Interface         | Responsive down to phones, light and dark, checked for WCAG A/AA with axe       |

| Order with reservations and supply          | Recall trace                         |
| ------------------------------------------- | ------------------------------------ |
| ![Order](docs/screenshots/order-detail.png) | ![Trace](docs/screenshots/trace.png) |

| Dark theme                                   | Phone                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------- |
| ![Dark](docs/screenshots/dashboard-dark.png) | <img src="docs/screenshots/mobile-orders.png" alt="Orders on a phone" width="260"> |

## Architecture

```mermaid
flowchart LR
  U[Browser: React] -->|REST + session cookie| API[Node.js API]
  API --> DB[(PostgreSQL)]
  FN[Azure Functions timers] --> DB
  FN -->|outbox events| ERP[ERP: SAP-style mock]
  API -.local development: same jobs in process.-> ERP
```

```
apps/api         Express REST API; generates its own OpenAPI document
apps/web         React single-page app
apps/functions   Serverless jobs: ERP dispatch, planning, housekeeping
apps/erp-mock    Stand-in ERP with idempotency and failure modes
packages/core    Business rules, SQL, migrations, jobs
packages/shared  Validation schemas, types, permissions (used by API and web)
infra            Azure Bicep
e2e              Playwright journeys, accessibility and layout checks
```

Details: [architecture](docs/architecture.md), [database design](docs/database.md),
[decisions](docs/adr).

## Run it

**With Docker**

```bash
docker compose up --build        # http://localhost:3000
```

**Without Docker** (Node 22+, PostgreSQL 16+)

```bash
createuser plantline --pwprompt --createdb     # password: plantline
createdb -O plantline plantline
createdb -O plantline plantline_test
npm ci
cp .env.example .env
npm run db:reset                 # migrate and load demo data (wipes this database)
npm run dev                      # web on :5173, API on :3000, mock ERP on :4000
```

The sign-in page offers one-click demo accounts (admin, sales, planner, warehouse, viewer). The
password is `Plantline-Demo-1`.

### A five-minute tour

1. As **sales**, create an order for more `FG-INK-BLACK` than is available and confirm it.
2. As **planner**, open the work order it raised and release it.
3. As **warehouse**, complete the work order; the waiting order becomes allocated. Ship it.
4. As **admin**, watch the ERP messages under _ERP integration_.
5. Open _Traceability_ and pick a raw material lot to see which customers received it.

## Quality

```bash
npm run check          # format, lint, types, unit and integration tests, build
npm run test:e2e       # browser journeys against the production build
```

Integration tests run against a real PostgreSQL, including race conditions: two users reserving the
same stock, two orders squeezing under one credit limit, a work order completed twice. CI runs the
same checks, builds the container and compiles the Azure template. See
[testing strategy](docs/testing.md).

## Deploy to Azure

`infra/main.bicep` and the manual _Deploy to Azure_ workflow. See [deployment](docs/deployment.md)
for setup and cost, and the [runbook](docs/runbook.md) for operations.

## Documentation

[Business needs and UX](docs/business-and-ux.md) ·
[API](docs/api.md) ·
[Contributing and bug workflow](CONTRIBUTING.md) ·
[Security](SECURITY.md)

## Known limits

Deliberately out of scope, and the first things a real rollout would need:

- One shipment per order; no partial or split deliveries.
- One warehouse and one currency; no invoicing or costing.
- The ERP is a mock. A real SAP system needs an adapter behind the `ErpClient` interface.
- Local sign-in only; a company deployment would use Microsoft Entra ID.
- Planning ignores capacity and calendars.

## License

[MIT](LICENSE)
