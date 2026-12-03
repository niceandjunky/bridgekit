# Bridgekit: Business Overview

> **Audience:** Product owners, operators, and non-technical stakeholders.

## Purpose

Bridgekit accepts a business occurrence, records it durably, and keeps each
registered destination outcome independently visible. This lets the source of
an event stop waiting for downstream systems without losing traceability of
what Bridgekit accepted or what remains outstanding.

This document describes the business capabilities and safeguards. Concrete
installation choices and project status belong in the
[product definition](../../README.md); runtime mechanics belong in the
[technical runtime guide](../technical/runtime.md).

## Business outcomes

- Preserve an auditable record of the accepted occurrence and the destination
  work derived from it.
- Deliver registered outcomes independently, so one unavailable destination
  does not conceal or cancel another destination's result.
- Retry eligible failures within an explicit policy instead of requiring the
  source to resend the original occurrence.
- Expose exhausted, terminal, and ambiguous outcomes for deliberate operator
  investigation.
- Synchronize registered systems by comparing source evidence, reconciling
  identity, and preparing the destination changes required to establish a
  consistent state.
- Require explicit review and activation where initial synchronization could
  otherwise associate records incorrectly.

## Outcome flow

1. **Receive:** A source system submits a supported business occurrence or a
   configured schedule initiates synchronization.
2. **Record:** Bridgekit validates and records the input needed to reconstruct
   its lineage.
3. **Prepare:** Bridgekit identifies every registered destination operation and
   the identity needed to perform it safely.
4. **Deliver:** Each destination operation proceeds independently and records
   its own outcome.
5. **Reconcile:** A synchronization process compares complete evidence and
   creates only the destination changes justified by that evidence.
6. **Escalate:** Exhausted, terminal, ambiguous, or reviewable outcomes remain
   visible for deliberate operator action.

A valid event for which no integration is registered may be acknowledged
without producing a destination outcome. Acknowledgement is not a promise that
a business integration exists.

## Safeguards

- Preserve the authoritative audit history and configured backups.
- Keep webhook secrets and destination credentials out of source control.
- Treat unresolved identity mappings as operational issues that can block a
  destination update.
- Retain terminal and exhausted failures for investigation rather than silently
  discarding them.
- Require review of ambiguous bootstrap evidence and explicit activation before
  recurring synchronization begins.
- Keep destination-only records explicitly classified as unmanaged when the
  synchronization process does not own them.

For the source-acknowledgement lifecycle, see [the webhook
overview](./webhooks.md). For concrete business scenarios, see [the example
application outcomes](./examples.md). For verified contracts, configuration,
and operations, including the complete
[Sync Bootstrap operator lifecycle](../technical/runtime.md#sync-bootstrap-operator-review),
use the [runtime guide](../technical/runtime.md) and
[webhook contract](../technical/webhooks.md).
