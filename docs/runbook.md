# Runbook

## First checks

1. `/ready`: if 503, the database is unreachable.
2. Application logs (JSON). Search by `reqId` from the error the user saw.
3. _Planning → Recent background jobs_ and _ERP integration_.

## ERP messages are not arriving

| Symptom                               | Cause                   | Action                                  |
| ------------------------------------- | ----------------------- | --------------------------------------- |
| `pending`, error "unreachable" or 5xx | ERP down                | Nothing; retries with backoff           |
| `pending`, error 401/403              | Wrong `ERP_API_KEY`     | Fix the secret, restart, _Send now_     |
| `dead`, error 422                     | ERP rejects the content | Fix master data in the ERP, then retry  |
| Many `pending`, no attempts           | Dispatcher not running  | Check the Function App (or `JOBS_MODE`) |

## Stock looks wrong

Open the item: every change is a ledger row with user and time. Correct with an adjustment and a
reason. Never edit tables by hand; the ledger and audit triggers will refuse updates and deletes.

## A user is locked out or has left

_Users_: reset the password or deactivate. Both end their sessions.

## Releases and rollback

Migrations run at start-up under a lock and only move forward. Make schema changes compatible with
the previous release (add, deploy, then remove), so rolling back code is safe.

## Backup

Azure keeps point-in-time backups for 7 days. Restore creates a new server; update the
`database-url` secret and restart.
