# Bridgekit: Business Overview

> **Audience:** Product owners, operators, and non-technical stakeholders.

## Purpose

Bridgekit's role in the integration workflow is to accept a business event, acknowledge it durably, and keep each registered destination outcome independently visible. See the [product definition](../../README.md) for installation scope and top-level boundaries.

This document owns the business outcomes and safeguards of that role; runtime mechanics belong in the [technical runtime guide](../technical/runtime.md).

## Capability status

**Current**

- HR `new-employee-joins` to Learning: create a learner.
- HR `employee-updated` to Learning: update a learner.
- Durable Trigger, Action, and Result history.
- Independent delivery outcomes and retry state.
- Configurable retention and offline outbound verification.
- Operator-activated, scheduled HR Employee polling and reconciliation to
  Learning, including create, update, and deactivation safeguards.

**Planned**

- Generic polling extensions and integrations for recruitment, CRM, booking, and other future systems.
- APP Database drivers beyond SQLite.

Planned capabilities are not operational commitments and must not be treated as available.

## Outcome flow

1. **Receive:** A source system submits a supported business event.
2. **Acknowledge:** Bridgekit validates and records the event before acknowledging it, decoupling the source from destination availability.
3. **Prepare:** Bridgekit identifies every registered destination operation.
4. **Deliver:** Each destination operation proceeds independently and records its own outcome.
5. **Escalate:** Exhausted or terminal failures remain visible for deliberate operator review.

A valid event for which no integration is registered may be acknowledged without producing a destination outcome. Acknowledgement is not a promise that a business integration exists.

## Safeguards

- Preserve the authoritative audit history and configured backups.
- Keep webhook secrets and destination credentials out of source control.
- Treat mapping failures as operational issues; they can block correct identity resolution.
- Retain terminal and exhausted failures for investigation rather than silently discarding them.
- Require operator review of ambiguous Bootstrap evidence and explicit
  activation before recurring HR Employee synchronization begins. Target-only
  records classified as outside the process remain unmanaged rather than
  receiving a fabricated source association.
- Keep Current and Planned claims separate when communicating capability.

For the concrete HR outcome, see [the webhook scenario](./webhooks.md). For
verified contracts, configuration, and operations, including the complete
[Sync Bootstrap operator lifecycle](../technical/runtime.md#sync-bootstrap-operator-review),
use the [runtime guide](../technical/runtime.md) and
[webhook contract](../technical/webhooks.md).
