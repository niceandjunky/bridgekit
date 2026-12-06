# ADR-0013: Operator-Started Sync Bootstrap

> **Audience:** Maintainers implementing Sync Bootstrap lifecycle behavior in
> the Engine or a Client Project.

**Status:** Accepted
**Date:** 2026-12-06
**Authors:** @niceandjunky, Copilot
**Related:** ADR-0012, #321

## Context

Sync Bootstrap polling acquires complete snapshots from a Source System and
Destination System. That work can be expensive and time-consuming, so beginning
it as an incidental consequence of Engine startup or worker advancement can
consume external capacity before an operator has deliberately admitted the
computation.

The existing lifecycle already distinguishes evidence acquisition, review, and
Bootstrap Activation. Compute admission must preserve those boundaries rather
than turning initial polling into implicit approval of a proposal or application
of the resulting baseline.

## Decision

The Engine owns an explicit Bootstrap Start boundary.

When registration creates a Sync Bootstrap Run for a `required-once` Sync
Schedule, the run begins in `AWAITING_START`. This durable state permits
inspection but neither invokes the Client Project Bootstrap contribution nor
begins either Poll Run. It also preserves the existing schedule gate for normal
Sync Runs until Sync Bootstrap succeeds.

Bootstrap Start is one Engine lifecycle command for one current Sync Bootstrap
Run. A successful command atomically changes only an `AWAITING_START` run to
`BOOTSTRAPPING` and records the resulting durable revision. The command then
returns; an isolated worker performs both source and Destination System polling
later. The persisted transition is the authorization, so a worker restart may
resume the run without requiring the operator to start it again.

Only the current/latest run may be started. Missing, historical, stale,
concurrent, and invalid-phase requests fail explicitly. A repeated request is
not an idempotent success, and a stale request never retargets authorization to
a different run.

The gate applies once to the initial expensive work of each immutable Sync
Bootstrap Run. Existing retry, refresh, review, and Bootstrap Activation behavior
continues after that authorization without another start command. A genuinely
new run requires its own Bootstrap Start.

Registration is idempotent. It creates `AWAITING_START` only when the current
`required-once` policy has no existing run, and it preserves active, failed,
reviewing, activating, and successful history across restart or upgrade. A
policy change to `none` stops applying the schedule gate without rewriting
Bootstrap history; a later change to `required-once` uses the existing history
or creates a new waiting run when none exists.

Bootstrap Start is Engine-owned lifecycle policy. Client Projects continue to
own entity-specific snapshot acquisition, mapping, and reconciliation behavior,
but cannot bypass the pre-polling gate. A disabled schedule may have its
Bootstrap Run started without enabling recurrence, and Bootstrap Activation
must preserve that prior schedule intent.

Schedule enablement and run-now commands do not start Sync Bootstrap and cannot
bypass `AWAITING_START`. Existing Bootstrap and schedule inspection surfaces
expose the waiting state and identify the required operator action.

## Considered alternatives

### Poll automatically during startup

Automatic polling is simple but does not give operators control over expensive
external computation. It also makes an operational restart potentially repeat
or resume work that was never deliberately admitted.

### Require separate starts for each Poll Run

Separate authorization would expose source and Destination evidence acquisition
independently, but a partial pair is not a useful Sync Bootstrap baseline. A
single run-level authorization keeps the operator decision aligned with the
immutable occurrence while the Engine remains responsible for coordinating both
polls.

### Perform polling inside the start command

Inline polling would make the durable authorization and expensive work one
long-running command. That weakens worker isolation, complicates retries and
restart recovery, and makes CLI latency depend on external systems. Persisting
the transition before returning keeps operator authorization explicit while
preserving the existing worker lifecycle.

## Consequences

- Required Sync Bootstrap creates durable, inspectable operator work before
  external polling begins.
- Engine restarts and duplicate registrations cannot silently create additional
  waiting runs or duplicate one run's polling admission.
- Operators can distinguish waiting for compute admission from active polling,
  review, activation, success, and failure.
- The Engine must enforce state, revision, current-run, and concurrency rules at
  the persistence boundary rather than relying on the CLI or a Client Project
  contribution.
- Starting Bootstrap does not mean approving review cases or activating their
  result; the existing explicit Bootstrap Activation boundary remains.
- A Client Project contribution executes only after Engine-owned admission, but
  retains ownership of domain-specific snapshot and reconciliation behavior.
