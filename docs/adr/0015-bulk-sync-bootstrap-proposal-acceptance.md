# ADR-0015: Bulk Sync Bootstrap Proposal Acceptance

> **Audience:** Maintainers implementing Sync Bootstrap review, persistence,
> and CLI behavior.

**Status:** Accepted
**Date:** 2026-12-10
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0012, ADR-0013

## Context

Bootstrap operators can currently approve, reject, or classify proposals one
at a time. This is repetitive for runs containing dozens or hundreds of
definite matching-rule outcomes, but a bulk shortcut must not overwrite an
explicit operator choice.

Matching-rule output is a proposal, not by itself an operator decision.
`AUTO_MATCH` and `PLANNED_CREATE` outcomes are currently persisted even though
they do not become review cases, while ambiguous manual-review outcomes and
Destination-only `UNMANAGED` outcomes do require review. Treating only the
currently visible case rows as the bulk operation's scope would make the
operator-visible acceptance boundary inconsistent with the proposal model.

## Decision

Bootstrap Proposal Acceptance is a distinct, review-only operation exposed by
`bootstrap approve-all`. It accepts every current, definite proposal that has
no current operator decision:

- a one-candidate Source-to-Destination mapping;
- a Planned Create outcome;
- an Auto Match outcome; and
- a Destination-only `UNMANAGED` outcome.

The operation never selects among two or more candidate pairings. It also
leaves an entire linked case group untouched when that group already contains
an active operator Approve, Reject, or Classify decision. A snapshot refresh
that invalidates a decision makes the resulting current proposal eligible
again; the invalidated decision remains historical audit evidence.

The command is atomic for invalid, stale, or concurrent evidence: if any
eligible proposal cannot be accepted safely, no proposal in the invocation is
changed. Intentionally ineligible proposals—ambiguous or already user-decided
ones—are skipped and reported rather than causing failure. A repeated
invocation succeeds with no eligible proposals accepted and does not replace
the provenance of an earlier decision.

Every accepted proposal receives the same reviewer, reason, expected snapshot
pair, and invocation timestamp. Decisions remain individually attributable as
if the corresponding review commands had been issued separately, and accepted
Auto Match and Planned Create proposals become inspectable through the normal
Bootstrap case/status surface.

The command accepts the current run in `AWAITING_REVIEW` or
`AWAITING_ACTIVATION`, preserves the existing latest-run selection and optional
optimistic revision model, and requires a reviewer, reason, and exact snapshot
pair. It does not require `--confirm` because it performs neither Bootstrap
Activation nor Action creation. `bootstrap apply --confirm` remains the
activation boundary.

Success reports distinct proposal-group totals, including accepted totals by
proposal outcome, user-decided skips, and ambiguous skips, together with the
resulting status and cases. Mirrored case rows describing the same relationship
count as one accepted proposal group.

## Considered alternatives

### Bulk-approve only current review cases

Limiting the command to rows currently shown as review cases would be a
smaller change, but it would silently exclude definite Auto Match and Planned
Create proposals despite the same operator request to accept all definite
matching-rule outcomes.

### Let matching-rule confidence resolve ambiguity

Allowing the operation to choose the highest-scoring candidate would turn
review convenience into a new reconciliation policy. Keeping every case with
two or more candidate pairings unresolved preserves the matching rules and
operator judgement as separate responsibilities.

### Require a confirmation flag

A second confirmation would reduce accidental invocation, but it would be
inconsistent with individual review commands and would add friction to
automation. Exact snapshot evidence, required attribution, and the all-or-none
transaction provide the review safeguard; activation retains its separate
explicit confirmation.

## Consequences

- Bootstrap inspection and persistence must represent operator acceptance of
  Auto Match and Planned Create outcomes even though ordinary activation does
  not newly require bulk acceptance.
- CLI and service responses need proposal-group identity and stable accepted
  and skipped summaries, not raw mirrored-row counts.
- Bulk acceptance must be implemented at the Engine persistence transaction
  boundary so all APP Database Dialects enforce the same atomicity,
  provenance, revision, and stale-evidence behavior.
- Existing one-item Approve, Reject, and Classify commands remain available and
  continue to preserve current operator choices against bulk acceptance.
