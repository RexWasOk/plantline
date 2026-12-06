# Security

Please report vulnerabilities privately through GitHub's _Report a vulnerability_ button rather
than a public issue.

## Measures in place

- bcrypt password hashes; hashed session tokens; sessions revoked on disable or password change.
- Server-side permission check on every route, covered by a test over all of them.
- Parameterised SQL only; input validated with shared schemas.
- Security headers and a Content Security Policy; anti-CSRF header; rate limits.
- Secrets in Key Vault on Azure; cookies are `Secure` there.
- CSV export neutralises spreadsheet formulas.

## Not in place

Multi-factor or single sign-on, account lockout beyond rate limiting, shared rate-limit storage,
and an independent security review. `DEMO_MODE` shows passwords on the sign-in page and must never
be enabled with real data.
