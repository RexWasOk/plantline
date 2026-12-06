# API

The full description is generated from the code and served at `/api/openapi.json`.

- Sign in with `POST /api/auth/login`; the session is an `HttpOnly`, `SameSite=Lax` cookie.
- Every non-GET request must send `X-Requested-With: plantline`.
- `POST /api/orders` accepts `Idempotency-Key`.
- Order changes send the `version` you last read.

| Status    | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| 400       | Input failed validation (`details.fields`)                      |
| 401 / 403 | Not signed in / role not allowed or CSRF header missing         |
| 404       | No such record                                                  |
| 409       | Stale version or illegal state change                           |
| 422       | A business rule refused it, for example `CREDIT_LIMIT_EXCEEDED` |
| 429       | Rate limited                                                    |

```bash
curl -c jar -H 'content-type: application/json' -H 'x-requested-with: plantline' \
  -d '{"email":"sales@plantline.example","password":"Plantline-Demo-1"}' \
  http://localhost:3000/api/auth/login
curl -b jar 'http://localhost:3000/api/orders?status=allocated'
```

Health: `/health` (process up) and `/ready` (database reachable).
