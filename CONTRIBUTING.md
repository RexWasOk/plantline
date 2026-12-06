# Contributing

1. Open or pick an issue.
2. Branch from `main`: `feat/<issue>-<name>` or `fix/<issue>-<name>`.
3. Commit using Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
4. Run `npm run check`, and `npm run test:e2e` for user-facing changes.
5. Open a pull request using the template. Keep it small.

Rules that matter here:

- Business rules go in `packages/core`, never in a route or a component.
- Anything that changes stock goes through `postMovement`.
- Schema changes are new migration files.

Bug severities and the triage flow are in [docs/testing.md](docs/testing.md#bug-workflow).
