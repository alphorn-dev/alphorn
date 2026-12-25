# Instance admin

Cross-tenant queries and mutations for the operator's admin panel (`src/app/admin/`). The root `AGENTS.md` applies too, including its rules on who may import this folder and on `recordAudit()`.

- **Operator log**: every mutation in `mutations.ts` also writes one `AdminAction` row (who did what to which project or user), in addition to the tenant's audit row where there is one.
  - Project changes: `recordAdminAction()` after the change.
  - User-level actions (lock, 2FA reset, sign-out, verify email): `userAction()`, which writes the row in the same transaction as the change.
- The operator log is operator-only: read it only from `src/app/admin/`, never show it to tenants.
- Its `metadata` follows the audit log rule: no secrets, tokens, channel config or payload data.
