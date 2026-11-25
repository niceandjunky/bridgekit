# HR Webhook Integration

> **Audience:** Product owners, HR and Learning stakeholders, and operators who need the business outcome without implementation details.

## Current scenario: new employee

When HR reports that a new employee has joined, Bridgekit acknowledges the event and, for the registered Current integration, prepares a Learning employee-creation outcome. The result is durable and independently trackable so Learning availability does not force HR to retry immediately.

Bridgekit protects this flow by:

- validating that the source event is well formed;
- suppressing duplicate delivery of the same source event;
- recording the accepted event before acknowledging it;
- separating destination delivery from source acknowledgement;
- retaining failures for operator investigation.

No CMS integration is registered.

## Current scenario: employee update

When HR reports an employee update, the registered Current integration prepares a Learning update. It requires an existing identity mapping; if the mapping is absent, the update cannot safely target a Learning record.

## Business result and escalation

A source receives an acknowledgement only after Bridgekit has durably accepted the event. Destination failure does not erase that record. Transient failures may be retried within configured operational limits; terminal or exhausted failures require operator review.

An accepted event with no registered integration is **not** a completed business outcome. It is accepted for processing and can finish with no destination action.

## Planned scope

Recruitment, CRM, booking, polling, reconciliation, and other destination flows are **Planned** until registered implementations and verification establish Current support.

For request payloads, routes, retry limits, configuration, database queries, and troubleshooting, use the canonical [technical webhook guide](../technical/webhooks.md).
