# CLAUDE.md

This file helps agents understand the repository's conventions, standards, and architecture.

## Tech Stack & Versioning

**Current Versions (Nov 2026):** When generating code, default to these versions and APIs unless the issue explicitly requires otherwise.

- **Node.js:** >=20.0.0 (LTS)
- **TypeScript:** 5.3+ (`strict: true` required)
- **Fastify:** 5.x (latest)
- **Zod:** 4.x (latest)
- **Vitest:** 5.x (latest)
- **better-sqlite3:** 11.x (latest)

**Dependency Strategy:**
- Use caret ranges (`^`) for all direct dependencies in `package.json`
- Patches auto-merge via CI; major versions open for review
- Agents should generate code against **current** versions, not training-data cutoff versions
- If a version feels stale (more than 6 months old), check `package.json` and update assumptions

**Key Patterns to Default To:**
1. **Validation:** Always use Zod for incoming payloads, transformations, and environment variables
2. **HTTP Server:** Fastify routes use `fastify.post()`, `fastify.get()`, etc.—not Express patterns
3. **Database:** No direct database drivers in application code. All persistence goes through **Core MCP** (`core_log_trigger`, `core_log_action`, `core_log_result`)
4. **Worker Errors:** Bree workers must catch all unhandled errors, log a FAILED state via Core MCP, and exit cleanly (never crash the parent)
5. **Testing:** Unit and integration tests use Vitest; mock outbound HTTP calls when `MOCK_OUTBOUND=true`

**What Not to Do:**
- Don't generate `any` types; use proper inference or explicit generics
- Don't import `pg`, `mysql2`, `sqlite3`, or `prisma` directly
- Don't use old Fastify plugin syntax
- Don't bypass the TAR (Trigger-Action-Result) logging lifecycle

See `GLOSSARY.md` for domain vocabulary (Trigger, Action, Adapter, Registry, etc.).

---

## Agent skills

### Issue tracker

GitHub Issues, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Five canonical labels map to: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo. See `docs/agents/domain.md`.
