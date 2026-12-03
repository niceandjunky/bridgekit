# Webhook Business Outcomes

> **Audience:** Product owners, integration stakeholders, and operators.

## What a webhook acknowledgement means

Bridgekit acknowledges a webhook only after it has validated the request and
durably recorded the accepted occurrence. The acknowledgement tells the
source that Bridgekit accepted responsibility for traceable processing; it
does not mean that every destination operation has already succeeded.

The distinction protects the source from destination outages and keeps
downstream work visible without requiring the source to wait for each
integration.

## Business lifecycle

1. **Validate:** Reject malformed requests or requests that cannot be trusted.
2. **Deduplicate:** Recognize repeated delivery of the same source occurrence
   without creating duplicate business work.
3. **Record:** Persist the Trigger before returning a successful
   acknowledgement.
4. **Prepare:** Determine which registered destinations apply and create the
   required Actions.
5. **Deliver:** Run each Action independently and record its Result.
6. **Retry or escalate:** Retry eligible failures according to policy; retain
   terminal, exhausted, and ambiguous failures for operator review.

## Outcomes and limitations

- A successful acknowledgement and a successful destination delivery are
  separate outcomes.
- One failed destination does not erase another destination's successful
  result.
- An accepted event with no registered integration is a validly recorded
  occurrence but does not produce a completed business outcome.
- A destination operation that depends on an unresolved identity mapping cannot
  safely proceed until that mapping is corrected or established.
- Where delivery is ambiguous, Bridgekit records the uncertainty and retries
  safely only when the operation has an appropriate idempotency boundary.

## Operational visibility

Operators can distinguish the accepted input, each destination Action, its
delivery attempts, and its latest Result. That audit trail supports escalation
without asking the source to reconstruct or resend the original business
event.

For request payloads, routes, retry limits, configuration, database queries,
and troubleshooting, use the canonical
[technical webhook guide](../technical/webhooks.md). For concrete outcomes
demonstrated by the example application, see
[the example business scenarios](./examples.md).
