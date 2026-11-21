# Copilot Repository Instructions

## Git & Pull Request Workflow
- **Never commit directly to `master` or `main`.**
- Unless already working on a Copilot-managed PR branch, ensure your local default branch is up to date, then create and switch to a new branch named `feat/issue-<number>-<short-slug>` (e.g., `feat/issue-3-add-auth`).
- Make clean, atomic commits as you complete each step of the vertical slice.
- Once all acceptance criteria and tests pass, push the branch and ensure a Pull Request exists with `Closes #<number>` in the description.

## Tech Stack & Architecture
- **Runtime:** Node.js (LTS) with strict TypeScript (`strict: true`, `module: "ESNext"`, `moduleResolution: "node"`) running as **ES Modules (`"type": "module"`)**. Always use `import`/`export` syntax (extensionless relative imports); **NEVER** use CommonJS `require()` or `module.exports`.
- **HTTP Server:** Fastify for webhook ingestion.
- **Task Runner:** Bree (using isolated Worker Threads) for polling and retries.
- **Validation:** Zod for all incoming payloads, transformations, and environment variables.
- **Testing:** Vitest for unit and integration tests.

## Critical Architectural Rules
1. **No Direct Database Access:** NEVER import database drivers (e.g., `pg`, `mysql2`, `sqlite3`, `prisma`) or use SQL strings in application code. All persistence MUST go through the Core MCP client (`core_log_trigger`, `core_log_action`, `core_log_result`, `core_get_transaction`).
2. **TAR Lifecycle:** Every transaction must follow Trigger -> Action -> Result logging in exact order.
3. **Offline Mock Mode:** All outbound HTTP clients must respect `MOCK_OUTBOUND=true` by short-circuiting external network calls after `core_log_action` and logging a simulated `200 OK` via `core_log_result`.
4. **Worker Isolation:** Bree workers must catch all unhandled errors, log a `FAILED` state via MCP, and exit cleanly without crashing the parent process.

## Testing & Database Rules
- **ES Modules Only in Tests:** NEVER use `require()` inside `.test.ts` files. Always import `describe`, `it`, `expect`, `vi`, and `beforeEach` from `vitest`.
- **Dynamic Imports & Mocking:** If you need to load a module *after* mocking `process.env` or dependencies, call `vi.resetModules()` and use dynamic `await import('./path')` instead of `require()`. Use `vi.mock()` or `vi.spyOn()` for mocks.
- **Type-Checking Note:** `tsconfig.json` excludes `**/*.test.ts`, so `npx tsc --noEmit` does not type-check test files—always verify test files directly with `MOCK_OUTBOUND=true npx vitest run <file>`.
- Always run tests with `MOCK_OUTBOUND=true` so outbound HTTP calls remain mocked.
- Foreign key constraints may be disabled in the test database environment when testing isolated fixtures, provided production migrations keep them enabled.

## Ticket & Implementation Workflow

### Creating Sub-Issues (`to-tickets`)
- **Self-contained context:** Include a 2–3 sentence "Context" section in every sub-issue summarizing the overarching goal and constraints from the parent spec so the implementer does not need to fetch the parent issue.
- **Exact file targets:** List the specific `.ts` source and `.test.ts` files to create or modify.
- **Scoped verification:** Include the exact CLI command to verify only the affected files: `MOCK_OUTBOUND=true npx vitest run <path-to-test-file>` and `npx tsc --noEmit`.
- **Parent linking note:** Include `Parent: #<number>` at the top of the sub-issue body if the GitHub sub-issue relationship cannot be linked automatically.

### Implementing Issues (`implement`)
- **Read only target files:** Start by reading only the files explicitly listed in the issue rather than searching the entire repository.
- **Targeted Vitest execution:** Always run Vitest in single-run mode (`MOCK_OUTBOUND=true npx vitest run <file>`) rather than watch mode, and scope it to the relevant test file. Run `npx tsc --noEmit` to verify types.
- **Stop after 2 failed attempts:** If `tsc` or `vitest` fails twice with the same error, stop and comment on the PR/issue with the error output instead of looping.
