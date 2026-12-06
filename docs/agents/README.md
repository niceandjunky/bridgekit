# Agent Documentation

> **Audience:** AI agents and automation contributing to Bridgekit.

Agent documents define repository workflow. They link to canonical product and runtime sources instead of restating them.

## Concern map

| Concern | Canonical source |
| --- | --- |
| Product scope, Current/Planned status, and installation choice | [Root README](../../README.md) |
| Public initializer, generated-project installation, Linux prerequisites, and systemd deployment | [Installation guide](../technical/installation.md) |
| Business outcomes, safeguards, and escalation | [Business overview](../business/overview.md) |
| Routes, webhook schemas, HMAC, deduplication, and HTTP responses | [Webhook runtime contract](../technical/webhooks.md) |
| Startup, configuration, APP Database, worker lifecycle, retention, deployment, and debugging | [Runtime guide](../technical/runtime.md) |
| Sync operator commands, options, confirmation, JSON, and exit behavior | [Sync CLI reference](../technical/cli-commands.md) |
| Read-only APP Database diagnosis | [APP Database query guide](../technical/database-queries.md) |
| Architecture and integration mechanics | [Technical architecture](../technical/architecture.md) |
| Domain terms and avoided terminology | [GLOSSARY](../../GLOSSARY.md) |
| Active and superseded architecture decisions | [ADR index](../adr/README.md) |
| Contribution, engineering, verification, and licensing rules | [Contributor guide](../../CONTRIBUTING.md) |
| GitHub issue and pull-request workflow | [Issue tracker](./issue-tracker.md) |
| Triage label mapping | [Triage labels](./triage-labels.md) |
| Domain-document navigation | [Domain docs](./domain.md) |

## Agent-only policy

- Read the relevant canonical source before changing behavior or documentation.
- Treat active ADRs as constraints; surface a conflict instead of silently overriding it.
- Keep new runtime facts in technical docs and new outcome claims in business docs.
- Do not recreate historical runbooks in `docs/agents/`.

Historical Phase 1 Zellis instructions are preserved only under the [ADR archive](../adr/archive/).
