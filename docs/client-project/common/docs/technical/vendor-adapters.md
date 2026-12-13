# Vendor-Specific Adapters

Keep vendor APIs, SDKs, SQL, field names, and operational quirks behind
Client Project-owned adapters or Drivers. Canonical Entities and shared
business policy must not depend on a vendor's model.

Baseline supplies generic HTTP and database transport primitives. A
vendor-specific adapter composes those primitives with the external System
contract; a Driver implements the source, snapshot, or delivery behavior
required by a registered operation.

## Select a boundary

Use a:

- source adapter for authenticated reads or polling;
- snapshot adapter when a Sync Process requires complete System state;
- Action Delivery Driver for external create, update, deactivate, or other
  operations;
- normalized database connection adapter when an external System is reached
  through a supported database.

The adapter owns the external System query or request. The Engine coordinates
persistence and lifecycle; application code must not bypass that coordination
with ad hoc outbound calls.

## Implementation order

1. Model the external System contract with Zod without weakening the canonical
   Entity.
2. Add a configuration branch to the environment schema for the supported
   connection types.
3. Implement the adapter or Driver against an injected clock/client/connection.
4. Register its contribution and required runtime configuration.
5. Map external results into stable Client Project projections.
6. Add unit tests with mocked outbound seams.
7. Add a real isolated database test when the adapter issues SQL.
8. Add an integration test for durable Action and Result behavior with
   `MOCK_OUTBOUND=true`.

Never commit API tokens, database URLs, certificates, or private payloads.
Document connection choice and required fields in `.env.example` without real
secrets.

## Failure and compatibility

Translate vendor-specific failures into explicit Driver outcomes. Preserve
retryable versus permanent classification and retain enough safe diagnostic
context to investigate a Result without exposing credentials.

When a vendor model changes, adapt at the System boundary. Avoid renaming
canonical fields, schedule names, or durable identities unless the business
model itself changed.

## Verify

```bash
MOCK_OUTBOUND=true npx vitest run <adapter-test-file>
npm run type-check
npm test
```

Mocking the outbound seam verifies Client Project behavior; it does not verify
credentials, connectivity, vendor permissions, or live contract compatibility.
