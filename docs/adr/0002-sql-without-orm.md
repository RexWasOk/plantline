# 2. Hand-written SQL, no ORM

**Context.** Correctness depends on row locks, recursive queries, views and constraints.

**Decision.** Use `pg` with parameterised SQL and numbered migration files.

**Consequences.** Full control and visible queries. Row types are asserted rather than generated, so
integration tests against a real database are required.
