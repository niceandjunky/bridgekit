# Agent Documentation

> **Audience:** AI agents and automation contributing to Bridgekit.

Agent documents define repository workflow. They link to canonical product and runtime sources instead of restating them.

## Concern map

| Concern | Canonical source |
| --- | --- |
| Product scope, Current/Planned status, and installation choice | [Root README](../../README.md) |
| Business outcomes, safeguards, and escalation | [Business overview](../business/overview.md) |
| Routes, webhook schemas, HMAC, deduplication, and HTTP responses | [Webhook runtime contract](../technical/webhooks.md) |
| Startup, configuration, APP Database, worker lifecycle, retention, deployment, and debugging | [Runtime guide](../technical/runtime.md) |
| Architecture and integration mechanics | [Technical architecture](../technical/architecture.md) |
| Domain terms and avoided terminology | [GLOSSARY](../../GLOSSARY.md) |
| Active and superseded architecture decisions | [ADR index](../adr/README.md) |
| GitHub issue and pull-request workflow | [Issue tracker](./issue-tracker.md) |
| Triage label mapping | [Triage labels](./triage-labels.md) |
| Domain-document navigation | [Domain docs](./domain.md) |

## Agent-only policy

- Read the relevant canonical source before changing behavior or documentation.
- Treat active ADRs as constraints; surface a conflict instead of silently overriding it.
- Keep new runtime facts in technical docs and new outcome claims in business docs.
- Do not recreate historical runbooks in `docs/agents/`.

Historical Phase 1 Zellis instructions are preserved only under the [ADR archive](../adr/archive/).

## Engineering and workflow policy

- Use Node.js 20 or newer, ESM, strict TypeScript, Fastify 5, Zod 4, Bree worker isolation, and Vitest.
- Use caret ranges for direct dependencies.
- Do not introduce CommonJS, `any`, or direct database drivers in application code.
- Preserve the TAR, worker-isolation, and offline-outbound guarantees described by the canonical technical and ADR sources.
- Tests must use ESM imports and explicit Vitest helpers. Run affected tests with `MOCK_OUTBOUND=true`, then run `npm run type-check` and `npm run lint`.
- Never commit directly to `master` or `main`; use an issue branch.
- Make clean, atomic commits and include the configured Co-authored-by trailer.
- Follow the [issue workflow](./issue-tracker.md), [triage labels](./triage-labels.md), and any matching local skill.
