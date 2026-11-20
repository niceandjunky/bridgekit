# Copilot Repository Instructions

## Tech Stack & Architecture
- **Runtime:** Node.js (LTS) with strict TypeScript (`strict: true`).
- **HTTP Server:** Fastify for webhook ingestion.
- **Task Runner:** Bree (using isolated Worker Threads) for polling and retries.
- **Validation:** Zod for all incoming payloads, transformations, and environment variables.
- **Testing:** Vitest for unit and integration tests.

## Critical Architectural Rules
1. **No Direct Database Access:** NEVER import database drivers (e.g., `pg`, `mysql2`, `sqlite3`, `prisma`) or use SQL strings in application code. All persistence MUST go through the Core MCP client (`core_log_trigger`, `core_log_action`, `core_log_result`, `core_get_transaction`).
2. **TAR Lifecycle:** Every transaction must follow Trigger -> Action -> Result logging in exact order.
3. **Offline Mock Mode:** All outbound HTTP clients must respect `MOCK_OUTBOUND=true` by short-circuiting external network calls after `core_log_action` and logging a simulated `200 OK` via `core_log_result`.
4. **Worker Isolation:** Bree workers must catch all unhandled errors, log a `FAILED` state via MCP, and exit cleanly without crashing the parent process.
