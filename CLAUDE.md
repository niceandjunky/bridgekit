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

## Agent Skills

**Local Skills Available:** This repo has 36+ installed skills in `.agents/skills/`. Before starting a task, **check if a skill exists that matches the user's request**.

### Finding and Loading Skills

1. **If the user invokes a skill (e.g., `/to-spec`, `/grilling`)**: First check `.agents/skills/<skill-name>/` for a local version before searching the public ecosystem.
2. **To load a local skill:** Use `skill` tool with the exact invocation name (e.g., `skill: "to-spec"` or `skill: "grill-with-docs"`).
3. **If a skill isn't pre-loaded:** Check the filesystem: `view /workspaces/bridgekit/.agents/skills/<skill-name>` to verify it exists locally.
4. **Domain-specific skills for this repo:**
   - `to-spec` — Break down requirements into a formal spec (use before `to-tickets`)
   - `to-tickets` — Convert a spec/plan into vertical-slice tracer bullets with blocking edges
   - `grill-with-docs` — Stress-test a plan against the codebase and glossary
   - `grilling` — Interview the user relentlessly until shared understanding is reached
   - `code-review` — Review changes against standards and spec
   - `diagnosing-bugs` — Diagnosis loop for hard bugs and regressions
   - `tdd` — Test-driven development (red-green-refactor)
   - `research` — Thorough investigation with source verification
   - `domain-modeling` — Build/sharpen the project's domain model
   - See `.agents/skills/` for the full list

### Issue Tracker

GitHub Issues, using the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage Labels

Five canonical labels map to: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain Docs

Single-context repo. See `docs/agents/domain.md`.
