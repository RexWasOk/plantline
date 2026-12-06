# 3. Transactional outbox for the ERP

**Context.** Calling the ERP inside a request couples availability; calling it after commit can lose
the message.

**Decision.** Write the event in the business transaction; deliver it later, at least once, in order
per record, with an idempotency key.

**Consequences.** The ERP lags by seconds and must de-duplicate. Failures are visible and retryable.
