# Agent Repository Guide

> **Audience:** AI agents contributing to Bridgekit.

Use the canonical source for each concern:

- Product outcomes and safeguards: [business documentation](./docs/business/overview.md)
- Runtime contracts, configuration, and operations: [runtime guide](./docs/technical/runtime.md)
- Domain vocabulary: [GLOSSARY.md](./GLOSSARY.md)
- Architectural decisions: [ADR index](./docs/adr/README.md)
- Agent workflow, issue tracking, triage, and domain navigation: [agent documentation](./docs/agents/README.md)

Do not copy product behavior or runtime details into agent guidance. Link to the source above instead.

## Engineering policy

- Use Node.js 20 or newer, ESM, strict TypeScript, Fastify 5, Zod 4, Bree worker isolation, and Vitest.
- Use caret ranges for direct dependencies.
- Do not introduce CommonJS, `any`, or direct database drivers in application code.
- Preserve the repository's TAR, worker-isolation, and offline-outbound guarantees described in the canonical technical and ADR documents.
- Tests must use ESM imports and explicit Vitest helpers. Run affected tests with `MOCK_OUTBOUND=true`, then run `npm run type-check` and `npm run lint`.

## Workflow

- Never commit directly to `master` or `main`; use an issue branch.
- Make clean, atomic commits and include the configured Co-authored-by trailer.
- Follow GitHub issue and pull-request policy in [issue-tracker.md](./docs/agents/issue-tracker.md).
- Use the canonical labels in [triage-labels.md](./docs/agents/triage-labels.md).
- Check for a matching local skill before beginning a task.
