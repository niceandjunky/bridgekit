# Bridgekit Agent Entry Point

Audience: AI agents and automation contributing to Bridgekit.

Start with the [canonical agent documentation index](docs/agents/README.md). It maps product, technical, terminology, ADR, issue, and triage concerns to their sources and defines repository-specific contribution policy.

Do not copy or override canonical documentation from this entry point.

---

## Git & Pull Request Workflow
- **Never commit directly to `master` or `main`.**
- Unless already working on a Copilot-managed PR branch, ensure your local default branch is up to date, then create and switch to a new branch named `feat/issue-<number>-<short-slug>` (e.g., `feat/issue-3-add-auth`).
- Make clean, atomic commits as you complete each step of the vertical slice.
- Once all acceptance criteria and tests pass, push the branch and ensure a Pull Request exists with `Closes #<number>` in the description.

## GitHub CLI & Git Rules
- **No GPG signing:** Never attempt to sign commits, tags, or comments with GPG (`gpg` is not configured). Always pass `--no-gpg-sign` when running `git commit` or `git tag`.
- **Direct GitHub CLI usage:** When creating PRs or commenting via the terminal, call `gh pr create`, `gh issue comment`, or `gh pr comment` directly without signing wrappers.
- **Prevent shell expansion:** Never pass Markdown containing backticks or special characters inside double quotes (`--body "..."`). Always pass PR descriptions and comment bodies via a single-quoted heredoc (`--body-file - << 'EOF'`) and strip any ANSI escape codes or internal tool tags.

## Two-Axis Code Review Logging
- Whenever `/implement` or `/code-review` completes its two-axis review (**Standards** and **Spec**), you MUST post a permanent audit comment on the active PR before ending your turn.
- If a PR does not exist yet when the review finishes (e.g., mid-feature before final criteria pass), push your branch and open a draft PR (`gh pr create --draft --fill`) so the review notes have a permanent home.
- Use `gh pr comment <pr-number> --body-file - << 'EOF'` (following the GitHub CLI rules above) to post a structured status report with:
1. **Status Header:** Assign one exact status per axis (**Standards** and **Spec**):
    - `All good` (No issues found)
    - `Issues found but all fixed` (Flagged and resolved in this run)
    - `Issues still outstanding` (Unresolved items remain)
2. **Commit & Scope:** The short commit SHA reviewed and which slice/step was evaluated.
3. **Fixed in This Run:** Bullet list of issues caught by the review agents and fixed (preserving the reasoning so we don't re-introduce regressions).
4. **Outstanding Issues:** Exact file paths, line numbers, and actionable details for anything left unresolved so a future session can pick up immediately without re-running `/code-review`.

### Re-review mode
- A re-review requires the exact SHA reviewed previously and that review's Standards and Spec findings.
- For an active PR, use the latest structured two-axis audit comment as the previous findings. For a local diff or PR without an audit comment, the caller must provide the previous findings explicitly.
- Review only `<previous-sha>...HEAD`. Resolve findings addressed by that new diff, carry unresolved findings forward, and report only unresolved or newly introduced regressions.
- Carry accepted architecture semantics forward as constraints. Reconsider one only when the new diff changes that boundary or regresses it.

### Boundary-sensitive reviews
- Before accepting a service-level precondition, determine whether the requirement names CLI or Client Project behavior or changes an Engine contract.
- For CLI or Client Project behavior, prefer enforcement at that composition boundary unless the Engine contract itself changes. Verify every public call site and focused test for the affected service.
- Treat this as a review judgement call, not a prohibition on Engine-level constraints.

## Tech Stack & Architecture
- **Runtime:** Node.js (`>=22.18.0`) with strict TypeScript (`target: "ES2024"`, `strict: true`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`) running as **ES Modules (`"type": "module"`)**. Always use `import`/`export` syntax with `.js` extensions on relative imports; **NEVER** use CommonJS `require()` or `module.exports`.
- **HTTP Server:** Fastify v5 for webhook ingestion.
- **Task Runner:** Bree (using isolated Worker Threads) for polling and retries.
- **Validation:** Zod v4 for all incoming payloads, transformations, and environment variables.
- **Testing:** Vitest v5 for unit and integration tests.

## Critical Architectural Rules
- **TAR Lifecycle:** Every transaction must follow Trigger -> Action -> Result logging in exact order.
- **Offline Mock Mode:** All outbound HTTP clients must respect `MOCK_OUTBOUND=true` by short-circuiting external calls after the Action is durably recorded and writing a simulated `200 OK` Result locally.
- **Worker Isolation:** Bree workers must catch all unhandled errors, log a `FAILED` state, and exit cleanly without crashing the parent process.

## Testing & Database Rules
- **Test-root discovery:** Before confirming test seams or creating the first red test in an unfamiliar package, inspect its authoritative test-runner configuration or package scripts. Record the applicable roots from `vitest.config.*` or package-level configuration and place the test under a configured root.
- **ES Modules Only in Tests:** NEVER use `require()` inside `.test.ts` files. Do not rely on implicit Vitest globals—explicitly import only the Vitest helpers actually used in the file (e.g., `import { describe, it, expect } from 'vitest'`), with zero unused imports.
- **Dynamic Imports & Mocking:** To load a module *after* mocking `process.env` or dependencies, call `vi.resetModules()` and use dynamic `await import('./path')` instead of `require()`. Use `vi.mock()` or `vi.spyOn()` for mocks.
- **Behavioral Test Quality:** Prefer observable contracts and concrete, hardcoded assertions over assertions that recompute implementation logic. Preserve distinct tests for distinct rules or boundaries, and extract fixture helpers only when they make the behavior easier to understand.
- **Database Test Isolation:** Test persistence against real isolated `:memory:` or per-test temporary SQLite databases. Close database handles and remove owned temp directories in teardown even when assertions fail. Test through a legitimate persistence interface rather than a mocked database.
- **Mocking & Resource Seams:** Mock external or injected seams only when the test is not claiming their correctness. Keep clocks, outbound clients, and similar nondeterministic dependencies controlled at the seam, while exercising the module under test.
- **Type-Checking & Linting:** `tsconfig.json` excludes `**/*.test.ts`, so `npm run type-check` skips test files. Always verify tests with `MOCK_OUTBOUND=true npx vitest run <file>` and check code style/imports with `npm run lint`.
- Always run tests with `MOCK_OUTBOUND=true` so outbound HTTP calls remain mocked.
- Foreign key constraints may be disabled in the test database environment when testing isolated fixtures, provided production migrations keep them enabled.

Use `/test-review` for periodic audits of existing suites. See the [contributor testing guide](CONTRIBUTING.md#testing-strategy) for the full test portfolio and review rules.

## Ticket & Implementation Workflow

### Creating Sub-Issues (`to-tickets`)
- **Self-contained context:** Include a 2–3 sentence "Context" section in every sub-issue summarizing the overarching goal and constraints from the parent spec so the implementer does not need to fetch the parent issue.
- **Exact file targets:** List the specific `.ts` source and `.test.ts` files to create or modify.
- **Scoped verification:** Include the exact CLI command to verify only the affected files: `MOCK_OUTBOUND=true npx vitest run <path-to-test-file>`, `npm run type-check`, and `npm run lint`.
- **Parent linking note:** Include `Parent: #<number>` at the top of the sub-issue body if the GitHub sub-issue relationship cannot be linked automatically.

### Implementing Issues (`implement` and `implement-spec`)
- **Progressive navigation:** Start with the issue-listed target files, then expand through affected imports, public call sites, worker/package boundaries, and verification surfaces.
- **Targeted Vitest execution:** Always run Vitest in single-run mode (`MOCK_OUTBOUND=true npx vitest run <file>`) rather than watch mode, scoped to the relevant test file. Run `npm run type-check` and `npm run lint` to verify types and ESM/lint rules.
- **Stop after 2 failed attempts:** If `type-check`, `lint`, or `vitest` fails twice with the same error, stop and comment on the PR/issue with the error output instead of looping.
