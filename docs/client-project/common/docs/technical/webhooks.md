# Extending Webhooks

The Engine hosts the HTTP listener. A Client Project contributes the domain
contract, validation, and integration behavior that turns an accepted Trigger
into one or more Actions.

## What the project owns

For each inbound Event, define:

- the System and Event identifier;
- a schema for the Event payload;
- the canonical Entity affected by the Event;
- the transform from external fields to a canonical representation;
- the destination operation and its delivery policy; and
- focused fixtures and tests for accepted and rejected payloads.

Do not register a business Event by relying only on the generic route. A valid
CloudEvent that has no registered integration may be accepted but produce no
Action.

## Trigger -> Action -> Result

Preserve this durable order:

1. validate and authenticate the inbound request;
2. deduplicate and persist the Trigger;
3. prepare an Action from the registered integration;
4. deliver it through the selected Driver;
5. persist the Result.

Keep external calls after the Action is durable. With `MOCK_OUTBOUND=true`,
delivery must short-circuit to a simulated successful Result without contacting
the external System.

## Implementation order

1. Add a typed Event and Zod schema beside the owning System contract.
2. Add the transformation and contribution registration.
3. Register the target operation and Action Delivery Driver.
4. Add unit tests for schema rejection and normalization.
5. Add integration coverage for the resulting TAR rows and simulated delivery.
6. Configure the webhook secret through the environment schema and keep real
   credentials outside source control.

## Verify

```bash
MOCK_OUTBOUND=true npx vitest run <webhook-test-file>
npm run type-check
npm test
```

For non-local use, send the same compact JSON representation that is HMAC
signed. A `202` confirms durable acceptance or duplicate recognition, not
successful downstream delivery; inspect persisted Actions and Results.
