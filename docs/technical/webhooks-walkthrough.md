# Technical Walkthrough: HR Webhook to Learning

> **Audience:** Engineers tracing the Current HR-to-Learning flow across its public boundaries.
>
> This page is an index through the implementation. It links to the canonical owner instead of restating contracts.

## 1. Confirm the business scenario

Start with the [Current HR-to-Learning outcome](../business/webhooks.md). It distinguishes source acknowledgement from a destination business result.

## 2. Enter through the HTTP seam

Follow the canonical route, CloudEvent shape, HMAC behavior, deduplication rule, and response cases in the [webhook runtime contract](./webhooks.md).

## 3. Cross the persistence boundary

The webhook path durably records a Trigger before acknowledgement. The APP Database boundary and startup/migration ownership are described in the [runtime guide](./runtime.md#app-database).

## 4. Construct Actions

The Trigger Processing stage selects matching destination Process Reactions from its injected registry and atomically records the complete Action set. Follow its Current claim and retry ownership in the [runtime worker lifecycle](./runtime.md#trigger-processing).

Adapter responsibility and the separation of preparation, transformation, and delivery are recorded in [ADR-0006](../adr/0006-async-trigger-processing-and-adapter-preparation.md).

## 5. Deliver and record Results

Action Delivery owns target calls, current Results, attempt history, retry behavior, and mapping persistence after a successful create. Follow the [Action Delivery contract](./runtime.md#action-delivery).

## 6. Trace failures

- Request or signature failures: [webhook troubleshooting](./webhooks.md#troubleshooting).
- Startup, database, worker, or retention failures: [runtime debugging](./runtime.md#debugging).
- Domain vocabulary: [glossary](../../GLOSSARY.md).
