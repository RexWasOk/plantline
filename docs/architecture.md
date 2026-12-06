# Architecture

## Components

| Part              | Technology                             | Responsibility                                 |
| ----------------- | -------------------------------------- | ---------------------------------------------- |
| `apps/web`        | React 19, React Router, TanStack Query | Screens; no business rules beyond input hints  |
| `apps/api`        | Node 22, Express 5                     | Sessions, authorisation, validation, HTTP      |
| `packages/core`   | TypeScript, `pg`, plain SQL            | All business rules and transactions            |
| `packages/shared` | zod                                    | Schemas, types, permissions used on both sides |
| `apps/functions`  | Azure Functions v4                     | Timers that run the jobs in `core`             |
| `apps/erp-mock`   | Express                                | Pretend ERP with idempotency and failure modes |

The API and the functions are two thin hosts over the same `core` package, so a rule cannot behave
differently depending on who triggered it.

## Request path

1. `helmet` headers, request id, structured log.
2. Rate limit, JSON body (1 MB cap), cookies, anti-CSRF header check.
3. The route registry looks up the session, checks the permission, parses the input with the
   shared zod schema.
4. A `core` service runs one database transaction.
5. Errors become `{ error: { code, message, details, requestId } }`.

One route declaration drives routing, validation, authorisation and `/api/openapi.json`.

## Order-to-delivery

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> confirmed: confirm (credit check)
  confirmed --> allocated: every line reserved
  allocated --> confirmed: reserved stock expired
  allocated --> shipped: goods issue
  shipped --> delivered: proof of delivery
  draft --> cancelled
  confirmed --> cancelled
  allocated --> cancelled
```

## Confirming an order

```mermaid
sequenceDiagram
  participant W as Web
  participant A as API
  participant D as PostgreSQL
  participant J as Dispatcher
  participant E as ERP
  W->>A: POST /orders/:id/confirm {version}
  A->>D: BEGIN; lock order, then customer
  A->>D: check version, state and credit
  A->>D: reserve lots (first expired, first out)
  A->>D: raise work order or requisition for shortfall
  A->>D: insert outbox event; audit; COMMIT
  A-->>W: updated order
  J->>D: claim oldest unsent event per order
  J->>E: POST document (Idempotency-Key)
  E-->>J: document number
  J->>D: mark sent
```

## Consistency and concurrency

| Risk                                   | Protection                                                  |
| -------------------------------------- | ----------------------------------------------------------- |
| Two users reserve the same stock       | Lot rows locked `FOR UPDATE`; `CHECK (reserved <= on_hand)` |
| Two orders slip under one credit limit | Customer row locked during the check                        |
| Two people edit one order              | `version` column; stale writes get HTTP 409                 |
| Double click creates two orders        | `Idempotency-Key` stored with a request hash                |
| Planning covers a shortage twice       | Advisory transaction lock around supply creation            |
| Deadlock between flows                 | Lots locked in a fixed order; `40P01` retried               |
| ERP down while orders change           | Outbox row committed with the business change               |
| ERP receives events out of order       | Only the oldest unsent event of an order is eligible        |
| ERP receives an event twice            | Event id sent as idempotency key                            |

## Background jobs

| Job                                        | Azure schedule  | Local      |
| ------------------------------------------ | --------------- | ---------- |
| ERP dispatch                               | every 30 s      | every 5 s  |
| Planning                                   | 06:00 IST daily | every 24 h |
| Housekeeping (sessions, keys, job history) | hourly          | hourly     |

Failed ERP sends back off from 30 s to 1 h and become `dead` after 8 attempts, or at once if the
ERP rejects the content. A dead event holds back later events of the same order until retried.

## Behaviour worth knowing

- Reservation is first-come: an order due later can hold stock an urgent order wants.
- Components are not reserved for work orders; they are consumed at completion.
- Cancelling an order withdraws unstarted supply raised for it. If another order was relying on
  it, the next planning run raises it again.
- Receipts and completions allocate waiting orders automatically. Adjustments and opening stock
  do not; use _Allocate stock_ on the order.
- Credit exposure counts confirmed, allocated and shipped orders. There is no invoicing, so
  delivered orders stop counting.
- Rate-limit counters are per instance.
