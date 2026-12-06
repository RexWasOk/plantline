# 4. Server-side sessions instead of JWTs

**Context.** Browser-only client; access must end immediately when a user is disabled.

**Decision.** Random token in an `HttpOnly` cookie; only its SHA-256 hash is stored.

**Consequences.** Instant revocation and nothing readable by scripts, at the cost of one lookup per
request. Cross-site writes are blocked by `SameSite` and a required custom header.
