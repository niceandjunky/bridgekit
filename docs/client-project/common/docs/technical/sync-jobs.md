# Extending Sync Jobs

A Sync Job is a registered Client Project process owned by one complete source
snapshot and its reconciliation with a destination System. The Engine owns
durable scheduling, occurrence coordination, Bootstrap gates, and retries.

## Define the process

Each Sync Process Definition names:

- a Source System and Polling Driver;
- a Destination System and Action Delivery capability;
- a Canonical Entity;
- recurrence and time zone;
- identity, desired-state, and reconciliation rules;
- an empty-snapshot policy; and
- optional Bootstrap behavior and policy.

Registration is explicit. Do not infer a process from a table name, Driver, or
System connection.

## Implementation order

1. Define the complete source snapshot contract and paging behavior.
2. Define the destination evidence needed for reconciliation.
3. Implement canonical projections and a deterministic identity rule.
4. Add reconciliation classifications for matched, proposed, ambiguous,
   absent, and unmanaged records as required by the business policy.
5. Register the process and schedule contribution.
6. Add Bootstrap review or activation behavior if initial population requires
   operator approval.
7. Add Action preparation and register the appropriate delivery Driver.
8. Test poll, reconcile, plan, apply, and retry behavior separately.

A source snapshot is a complete snapshot or a failed attempt; it is not a
partially usable batch. Missed schedule boundaries may coalesce, but a durable
Sync Run and its TAR records remain the operator's evidence.

## Operate safely

Inspect the generated process names and available operator commands in this
project's root README. Prefer review and apply steps over one-off direct writes.
`run-now` durably accepts a scheduled run; it does not prove that delivery has
finished. `apply` proves durable activation, not external completion.

## Verify

```bash
MOCK_OUTBOUND=true npx vitest run <sync-test-file>
npm run type-check
npm test
```

Use controlled snapshots in tests. Cover unchanged, update, create, deactivate,
empty, ambiguous, retry, and failure outcomes when those policies exist.
