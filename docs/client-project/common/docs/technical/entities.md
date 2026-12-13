# Extending Entities

An Entity represents a stable business concept in the Client Project. The
APP-owned canonical model is intentionally independent of one HR System,
Learning System, or database schema.

## Public seams

A complete Entity contribution usually includes:

1. a canonical type and Entity Definition;
2. validation at inbound and persistence boundaries;
3. an APP migration and repository;
4. identity or mapping configuration when external Systems refer to it; and
5. projections or transformations for each System contract.

Keep Engine persistence primitives separate from business queries. A repository
should expose the operations the project needs without making callers
understand table details.

## Implementation order

1. Add or change the canonical Entity contract in the project's `src/entities`
   or `src/systems/app` area.
2. Add a forward-only database migration and review its dependency list.
3. Implement repository behavior against a real isolated test database.
4. Register the Entity Definition, repository, migration, and materializer in
   the Client Project contribution.
5. Add or update System-specific contracts and transformations, but do not
   embed external field names in the canonical type.
6. Add focused identity and persistence tests before wider integration tests.

Do not use a display value as durable identity when an external System Record
ID or stable business identity is available. Document the chosen correlation
rule in [the glossary](../../GLOSSARY.md) and, for non-obvious choices, an ADR.

## Verify

```bash
MOCK_OUTBOUND=true npx vitest run <entity-test-file>
npm run type-check
npm run build
```

Use a real in-memory or temporary APP database in persistence tests. Close the
database handle in teardown and assert observable records, relationships, and
soft-delete behavior rather than implementation SQL details.
