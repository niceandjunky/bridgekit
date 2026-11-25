# Bridgekit: Business Overview

## Current purpose

Bridgekit accepts business events over HTTPS, validates them, records an authoritative audit trail, and performs registered integrations asynchronously. This separation lets the source system receive a prompt acceptance response while Bridgekit handles destination-specific work independently.

## Current integration scope

The only registered business flows are:

- HR `new-employee-joins` to Learning: create a learner record.
- HR `employee-updated` to Learning: update an existing learner record using an APP Database mapping.

Other systems and flows are not advertised as Current. CMS, recruitment, CRM, booking, polling, and reconciliation are Planned unless a separate implemented adapter or worker establishes them.

## How the current flow works

1. **Receive:** HR sends a CloudEvents v1.0 payload to the webhook route.
2. **Validate:** Bridgekit validates required event fields and, when enabled, verifies the HMAC-SHA256 signature with `HR_WEBHOOK_SECRET`.
3. **Record:** Bridgekit deduplicates the source event and writes a pending Trigger to the APP Database.
4. **Accept:** Bridgekit returns `202 Accepted` before destination processing starts.
5. **Prepare Actions:** A background worker resolves every registered Adapter and atomically creates the complete Action set.
6. **Deliver Actions:** A separate worker delivers each durable Action to Learning and records its own Result and retry state.

A valid webhook for which no Adapter is registered is still accepted, but Trigger Processing completes with zero Actions. Route acceptance is therefore not the same as registered integration support.

## Business benefits

- **Durable audit history:** The APP Database holds Triggers, Actions, Results, delivery attempts, mappings, and retry state.
- **Prompt acknowledgement:** Source systems are decoupled from Learning availability.
- **Independent delivery retries:** One Action's retry state does not restart the Trigger or another Action.
- **Offline verification:** `MOCK_OUTBOUND=true` exercises transformation and persistence without calling an external service.
- **Controlled retention:** Configured cleanup removes expired Trigger histories.

## Resilience boundaries

Retry limits are configured separately for Trigger Processing and Action Delivery. The default cap is five attempts for each stage, and both workers currently run on the fixed `PROCESSING_INTERVAL_MS` schedule. Terminal failures are not retried. Ambiguous delivery outcomes are retried with stable idempotency keys.

Bridgekit does not currently run polling or reconciliation workers, ship records to an external Core service, or expose an action-status management route. Those capabilities require explicit implementation and should be labelled Planned until then.

## Safeguards and next steps

Secrets, APP Database backup, Learning credentials, and retention remain operator responsibilities. Future integrations should add code, tests, and a decision record before being advertised as Current.

For the concrete HR scenario, see [the webhook business walkthrough](./webhooks.md). For implementation and operations, see [the runtime overview](../technical/runtime.md).
