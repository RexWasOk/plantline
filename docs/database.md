# Database design

PostgreSQL 16. The schema is in `packages/core/migrations`; applied migrations are checksummed and
must never be edited.

```mermaid
erDiagram
  users ||--o{ sessions : has
  customers ||--o{ sales_orders : places
  sales_orders ||--|{ sales_order_lines : contains
  items ||--o{ sales_order_lines : "ordered as"
  items ||--o{ bom_components : "made from"
  items ||--o{ lots : "stocked as"
  lots ||--o{ stock_movements : "ledger of"
  lots ||--o{ reservations : "promised by"
  sales_order_lines ||--o{ reservations : holds
  items ||--o{ production_orders : "produced by"
  items ||--o{ purchase_requisitions : "bought by"
  sales_order_lines |o--o{ production_orders : "may raise"
  sales_order_lines |o--o{ purchase_requisitions : "may raise"
  production_orders |o--o| lots : outputs
  sales_orders ||--o| shipments : "fulfilled by"
  shipments ||--|{ shipment_lines : contains
  lots ||--o{ shipment_lines : "shipped from"
```

Standalone tables: `outbox_events`, `audit_log`, `job_runs`, `idempotency_keys`.

## Design choices

**Stock is a ledger.** `stock_movements` is append-only. `lots.qty_on_hand` is a cached sum kept by
a trigger, which is fast to read and cannot drift from application code.

**Invariants live in the database.** Non-negative stock, no over-reservation, immutable history,
unique customer reference per customer and valid status values are constraints and triggers.

**Exact numbers.** Quantities are `numeric(14,3)`, money `numeric(14,2)`. JavaScript arithmetic is
rounded after every step.

**Calendar dates are dates.** Due and expiry dates are `date`, read as strings, and evaluated in
`PLANT_TIMEZONE`.

**Derived data is a view.** `item_positions` computes on hand, reserved, expired, available,
demand, incoming and projected stock:

`projected = available + incoming − order demand − component demand`

**Genealogy needs no extra table.** A production lot points to its work order; the consumption
movements of that work order point to the input lots.

## Indexes

Chosen for the actual queries: status and due date on orders and supply, a partial index on lots
with stock for FEFO, a partial index on due outbox events, and foreign keys used in joins.

## Scaling notes

`item_positions` aggregates on every read. That is fine for thousands of items; beyond that, a
maintained balance table per item would replace it. The audit and movement tables would be
partitioned by month.
