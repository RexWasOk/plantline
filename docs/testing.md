# Testing and quality assurance

## Levels

| Level         | Tool                                | Covers                                                                   |
| ------------- | ----------------------------------- | ------------------------------------------------------------------------ |
| Static        | TypeScript strict, ESLint, Prettier | Types and common mistakes                                                |
| Unit          | Vitest                              | Schemas, permissions, rounding, job registration, client address parsing |
| Integration   | Vitest + real PostgreSQL            | Business rules, constraints, race conditions, outbox                     |
| API           | Supertest                           | Authentication, roles on every route, CSRF, validation, idempotency      |
| Component     | Testing Library                     | Form validation, CSV safety, assistive markup                            |
| End to end    | Playwright                          | Cross-role journeys on the production build                              |
| Quality gates | axe, Playwright                     | WCAG A/AA, phone width, console clean under CSP                          |

The database is not mocked: most of what can go wrong here is in SQL, locks and constraints.

## Running

```bash
npm test                 # needs TEST_DATABASE_URL (name must end in _test; it is wiped)
npm run test:coverage
npm run build && npx playwright install chromium && npm run test:e2e
```

## Manual test cases before a release

| ID  | Steps                                                                | Expected                                            |
| --- | -------------------------------------------------------------------- | --------------------------------------------------- |
| M1  | Confirm an order as `SMALLCO` worth more than ₹25,000                | Refused with the limit; order stays draft           |
| M2  | Edit one draft in two tabs, save both                                | Second save reports a conflict                      |
| M3  | `POST /admin/mode {"mode":"down"}` on the mock ERP, confirm an order | Event stays pending with an error; sends after `up` |
| M4  | Complete a work order with too little material                       | Refused with the shortfall; stock unchanged         |
| M5  | Walk an order using only the keyboard                                | Every control reachable, focus visible              |
| M6  | Print an order                                                       | Navigation hidden, content legible                  |

## Bug workflow

1. Report with the bug template (severity S1 to S4, steps, request id).
2. Triage within a working day: confirm, label severity and area.
3. Write a failing test that reproduces it.
4. Fix on `fix/<issue>-<name>`; the pull request closes the issue.
5. CI must pass; verify in the deployed environment before closing S1 and S2.

## Not covered

Load testing, penetration testing, cross-browser runs beyond Chromium, and a live SAP system.
