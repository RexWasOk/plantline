# 1. One deployable API plus serverless jobs

**Context.** Order, stock and production changes must commit together. One developer maintains it.

**Decision.** A modular monolith with one database. Scheduled work runs in Azure Functions that
import the same domain package.

**Consequences.** Simple transactions and operations. Modules cannot scale or deploy separately; if
that is needed, the outbox is the natural seam.
