---
name: test-review
description: Audit selected Vitest suites for behavioral risk gaps, redundant evidence, and flaky setup.
disable-model-invocation: true
---

# Test Review

Audit an existing Vitest suite for weak evidence, accumulated redundancy, and
resource hazards. Default to **audit-only**; edit files only when the caller
explicitly requests apply mode.

This skill reviews an existing suite. `/implement` owns focused tests for a new
slice, while `/code-review` evaluates Standards and Spec for a changed diff.

## 1. Pin the scope

The caller must identify test files, a package, or a suite. If the scope is
ambiguous, ask which files or subsystem to audit.

Completion criterion:

- Every test file in scope is listed.
- Corresponding production modules, public call sites, and available specs or
  issue acceptance criteria are identified.
- The applicable `vitest.config.*` and package test commands have been read.

## 2. Build the evidence map

Read the scoped tests and source as a whole before proposing changes. For each
test, identify:

- the observable rule, boundary, or failure mode it protects;
- the interface or seam it crosses;
- its result, state, side-effect, and error assertions;
- resources it owns;
- mocks or fakes it introduces.

Use source branches, configuration choices, errors, timeouts, and retry states to
find candidates. Promote a candidate to a risk gap only when it represents a
distinct observable contract or a credible failure mode.

Completion criterion:

- Every test is mapped to at least one behavioral rule.
- Unmapped tests and source risks without test evidence are explicit candidates.

## 3. Evaluate the suite

Read the canonical testing policy in
[`CONTRIBUTING.md`](../../../CONTRIBUTING.md#testing-strategy). Apply it with
judgement.

### Critical risk gaps

Report missing evidence for public contracts, lifecycle invariants, accepted
specifications, meaningful error states, persistence effects, worker isolation,
retries, boundaries, or configuration combinations that can change observable
behavior.

Do not require a test for every internal branch or every impossible state.

### Redundant or weak evidence

Report tests that:

- duplicate another test's behavioral rule without adding diagnostic value;
- assert an implementation detail rather than an observable contract;
- recompute implementation logic inside an expectation;
- prove only that a mock was called while the meaningful outcome remains
  untested;
- assert a TypeScript fact without protecting runtime behavior.

Preserve separate tests for distinct rules or boundaries even when they traverse
the same source lines.

### Flakiness and maintenance

Report:

- shared or hardcoded disk database paths;
- database or connection handles without reliable teardown;
- temp resources created without immediate cleanup registration;
- timing, ordering, environment, or global-state leakage;
- repeated nontrivial setup that obscures the scenario;
- helper extraction or parameterization that would make the suite clearer.

For persistence behavior, require real isolated SQLite. At non-persistence
seams, mocks and fakes are valid when their adapter's correctness is not the
claim.

Separate **confirmed findings** from **cleanup candidates**. A finding is
confirmed only when the evidence identifies a concrete behavioral or maintenance
risk. Style preference alone is a candidate.

Completion criterion:

- Each finding has a category, exact file and test location, evidence, and
  proposed action.
- Overlapping findings are consolidated.

## 4. Run the relevant checks when useful

Use the narrowest configured command from the applicable test configuration.
Always set `MOCK_OUTBOUND=true` when running Vitest. Run type-checking or lint only
when the audit's scope or proposed edits require it.

Do not use a passing suite as proof that a missing scenario is covered.

Completion criterion:

- Commands, pass/fail results, and flakes observed during the audit are recorded.
- Any command failure is reported explicitly rather than treated as a test gap.

## 5. Report the audit

Present findings in this order:

1. **Scope and suite map**: files, source interfaces, and test layers reviewed.
2. **Summary**: counts for confirmed gaps, confirmed weak/redundant evidence,
   and confirmed flakiness/maintenance issues.
3. **Critical risk gaps**.
4. **Redundant or weak evidence**.
5. **Flakiness and maintenance**.
6. **Cleanup candidates**.
7. **Recommended follow-up tickets**: bounded by package or coherent subsystem.

For every confirmed finding, include:

- exact file and `it()` or suite name;
- observable rule or risk;
- why current evidence is insufficient or duplicated;
- a concrete proposed scenario or edit.

Do not claim that a line or branch is uncovered when the branch's behavior is
already established through another valid interface unless that existing test
has a specific weakness.

## 6. Apply only with explicit authorization

Stop after the report unless the caller explicitly asks for `--apply` or
equivalent apply mode.

In apply mode:

1. Add or retain focused tests before deleting weaker coverage.
2. Preserve concrete hardcoded outcomes and distinct boundaries.
3. Use real isolated persistence and reliable resource teardown.
4. Extract only setup that is nontrivial, repeated, and obscuring.
5. Run the narrow affected Vitest command with `MOCK_OUTBOUND=true`, then
   `npm run type-check` and `npm run lint`.
6. Stop after two failed attempts with the same validation error and report the
   output rather than looping.
7. Give the caller a final changed-file summary and verification results.
