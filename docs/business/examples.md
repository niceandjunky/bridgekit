# Example Application: Business Outcomes

> **Audience:** Product owners, integration stakeholders, and operators
> evaluating the outcomes demonstrated by the Bridgekit example application.

The example application uses HR, Learning, and Employee scenarios to show how
Bridgekit turns source activity into durable destination outcomes. The examples
are domain-specific, but they do not depend on a particular external vendor.

## Event-driven employee lifecycle

### A new employee joins

When HR reports that a new employee has joined, the example application:

1. durably records and acknowledges the event;
2. establishes or resolves the employee's canonical identity;
3. prepares a Learning employee-creation Action;
4. records the delivery result independently of the HR acknowledgement; and
5. retains or retries delivery failures according to the configured policy.

This outcome lets onboarding continue without requiring the HR system to wait
for Learning availability.

### Employee information changes

When HR reports an employee update, the example application prepares the
corresponding Learning update. It must resolve both the employee's canonical
identity and the Learning record mapping before delivery. If a referenced
manager must also be represented, that relationship is resolved through the
same identity store.

An unresolved mapping produces a visible processing problem rather than a
guess about which Learning record should change.

## Scheduled employee reconciliation

The example application also demonstrates an operator-gated HR-to-Learning
synchronization process:

- acquire complete HR and Learning evidence;
- compare the snapshots using declared identity fields;
- expose missing, ambiguous, or destination-only records for review;
- require accountable decisions and explicit activation before recurring
  synchronization; and
- schedule later reconciliation runs.

Once activated, the process can:

- create a Learning record for an employee present in HR;
- update a Learning record whose source-authoritative values changed; and
- deactivate a Learning employee no longer present in the authoritative HR
  evidence, while retaining the record for audit or recovery.

This reconciliation path helps operators establish and maintain a safe baseline
instead of relying on individual webhook delivery alone.

## Business safeguards

- HR acknowledgement is separate from Learning delivery.
- Repeated source events do not create duplicate destination work.
- Identity ambiguity is reviewed rather than silently matched.
- Destination-only records can be classified as unmanaged instead of acquiring
  an invented HR association.
- Activation uses reviewed evidence and does not occur implicitly.
- Delivery and reconciliation failures remain auditable for investigation.

## Boundaries of this example

This application demonstrates HR-to-Learning employee synchronization. It does
not demonstrate every possible business domain or destination, routine polling
of every destination, or integration with every database and connection type.
Those choices remain concrete Integration Definition work for a Client Project.

For the generic webhook lifecycle, see [Webhook Business
Outcomes](./webhooks.md). For product boundaries, configuration, and
installation choices, see the [root README](../../README.md). Runtime details
belong in the [technical architecture](../technical/architecture.md) and
[runtime guide](../technical/runtime.md).
