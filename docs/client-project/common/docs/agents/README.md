# Agent Documentation

> **Audience:** AI agents and automation extending this Client Project.

Use this directory for project-specific navigation and invariants. Keep
business needs in `../business/`, implementation and operation guidance in
`../technical/`, and architectural decisions in `../adr/`.

## Start here

1. Read the project [README](../../README.md) for template scope, setup, and
   verification.
2. Read the [glossary](../../GLOSSARY.md) before naming domain concepts.
3. Identify whether the change concerns an Entity, Webhook, Sync Job, or
   vendor adapter using the [technical index](../technical/README.md).
4. Follow the affected behavior from contribution registration through its
   focused tests.
5. Run `npm run verify` with `MOCK_OUTBOUND=true`.

## Project boundaries

- The Client Project owns domain contracts, mappings, persistence, System
  connections, Drivers, schedules, and business policy.
- Engine owns the durable runtime, Trigger -> Action -> Result lifecycle,
  workers, retries, and generic Sync mechanics.
- Baseline owns generic transport primitives. Import only supported public
  package roots.
- External vendor details belong behind adapters or Drivers; do not leak them
  into canonical Entities or shared business terminology.

## Add guidance deliberately

Add documentation when a change introduces a stable project workflow, domain
term, operator command, or extension seam. Link to an existing canonical page
instead of repeating implementation facts. Do not copy private credentials,
payloads, database files, or monorepo-only guidance into this project.
