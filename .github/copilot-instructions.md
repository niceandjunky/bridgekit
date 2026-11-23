# Copilot Repository Instructions

## Git & Pull Request Workflow
- **Never commit directly to `master` or `main`.**
- Unless already working on a Copilot-managed PR branch, ensure your local default branch is up to date, then create and switch to a new branch named `feat/issue-<number>-<short-slug>` (e.g., `feat/issue-3-add-auth`).
- Make clean, atomic commits as you complete each step of the vertical slice.
- Once all acceptance criteria and tests pass, push the branch and ensure a Pull Request exists with `Closes #<number>` in the description.

## GitHub CLI & Git Rules
- Never attempt to sign comments, commits, or tags with GPG (`gpg` is not configured).
- When commenting on GitHub issues or PRs via the terminal, always use `gh issue comment <number> --body "..."` directly without GPG signing flags or wrappers.

## Tech Stack & Architecture
- **Runtime:** Node.js (`>=20.0.0`) with strict TypeScript (`strict: true`, `module: "ESNext"`, `moduleResolution: "node"`) running as **ES Modules (`"type": "module"`)**. Always use `import`/`export` syntax with extensionless relative imports; **NEVER** use CommonJS `require()` or `module.exports`.
- **HTTP Server:** Fastify v5 for webhook ingestion.
- **Task Runner:** Bree (using isolated Worker Threads) for polling and retries.
- **Validation:** Zod v4 for all incoming payloads, transformations, and environment variables.
- **Testing:** Vitest v5 for unit and integration tests.

## Critical Architectural Rules
- **TAR Lifecycle:** Every transaction must follow Trigger -> Action -> Result logging in exact order.
- **Offline Mock Mode:** All outbound HTTP clients must respect `MOCK_OUTBOUND=true` by short-circuiting external network calls after `core_log_action` and logging a simulated `200 OK` via `core_log_result`.
- **Worker Isolation:** Bree workers must catch all unhandled errors, log a `FAILED` state, and exit cleanly without crashing the parent process.

## Testing & Database Rules
- **ES Modules Only in Tests:** NEVER use `require()` inside `.test.ts` files. Do not rely on implicit Vitest globals—explicitly import only the Vitest helpers actually used in the file (e.g., `import { describe, it, expect } from 'vitest'`), with zero unused imports.
- **Dynamic Imports & Mocking:** To load a module *after* mocking `process.env` or dependencies, call `vi.resetModules()` and use dynamic `await import('./path')` instead of `require()`. Use `vi.mock()` or `vi.spyOn()` for mocks.
- **Type-Checking & Linting:** `tsconfig.json` excludes `**/*.test.ts`, so `npm run type-check` skips test files. Always verify tests with `MOCK_OUTBOUND=true npx vitest run <file>` and check code style/imports with `npm run lint`.
- Always run tests with `MOCK_OUTBOUND=true` so outbound HTTP calls remain mocked.
- Foreign key constraints may be disabled in the test database environment when testing isolated fixtures, provided production migrations keep them enabled.

## Ticket & Implementation Workflow

### Creating Sub-Issues (`to-tickets`)
- **Self-contained context:** Include a 2–3 sentence "Context" section in every sub-issue summarizing the overarching goal and constraints from the parent spec so the implementer does not need to fetch the parent issue.
- **Exact file targets:** List the specific `.ts` source and `.test.ts` files to create or modify.
- **Scoped verification:** Include the exact CLI command to verify only the affected files: `MOCK_OUTBOUND=true npx vitest run <path-to-test-file>`, `npm run type-check`, and `npm run lint`.
- **Parent linking note:** Include `Parent: #<number>` at the top of the sub-issue body if the GitHub sub-issue relationship cannot be linked automatically.

### Implementing Issues (`implement`)
- **Read only target files:** Start by reading only the files explicitly listed in the issue rather than searching the entire repository.
- **Targeted Vitest execution:** Always run Vitest in single-run mode (`MOCK_OUTBOUND=true npx vitest run <file>`) rather than watch mode, scoped to the relevant test file. Run `npm run type-check` and `npm run lint` to verify types and ESM/lint rules.
- **Stop after 2 failed attempts:** If `type-check`, `lint`, or `vitest` fails twice with the same error, stop and comment on the PR/issue with the error output instead of looping.
