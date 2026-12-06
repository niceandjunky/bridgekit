# Bridgekit Documentation

> **Audience:** Anyone looking for the authoritative source for a Bridgekit concern.

Documentation is separated by audience and ownership:

| Directory | Audience | Authoritative concern |
| --- | --- | --- |
| [`business/`](./business/) | Product and non-technical stakeholders | Outcomes, safeguards, escalation, and capability status under the root status vocabulary |
| [`technical/`](./technical/) | Engineers, integrators, and operators | Current routes, configuration, schemas, persistence, workers, deployment, debugging, and integration mechanics |
| [`agents/`](./agents/) | AI agents contributing to the repository | Repository workflow, issue policy, triage policy, and documentation navigation |
| [`adr/`](./adr/) | Maintainers and contributors | Active architectural decisions, tradeoffs, and archived superseded decisions |

Shared domain terminology belongs in the root [`GLOSSARY.md`](../GLOSSARY.md); it is not an implementation scratch pad.

Human contributors should start with the root [`CONTRIBUTING.md`](../CONTRIBUTING.md) for setup, repository conventions, verification, and licensing requirements. The
[installation guide](./technical/installation.md) separates Example Project
end-user, Client Project developer, and Engine/Baseline monorepo setup.

Package maintainers and consumers moving from combined imports should use the
[package release and installation guide](./technical/package-release.md).

## Ownership rules

- Keep product definition, the status-label vocabulary, navigation, and installation choice in the root [`README.md`](../README.md). Keep detailed audience-specific installation commands in the [installation guide](./technical/installation.md). Business documents apply that vocabulary to capabilities in their audience's context.
- Keep business documents free of schemas, TypeScript examples, environment-variable tables, and implementation troubleshooting unless a detail is essential to a business safeguard.
- Put verified runtime facts in one technical document and link to that document from other audiences.
- Put agent-specific policy in `agents/`; do not copy runtime or product claims there.
- Keep active, forward-looking decisions in `adr/`. Superseded decisions belong in [`adr/archive/`](./adr/archive/) and point to active replacements.

Use the [root status vocabulary](../README.md#status-language) whenever a document distinguishes implemented behavior from future capability.
