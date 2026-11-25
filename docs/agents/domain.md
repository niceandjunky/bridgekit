# Domain Documentation

> **Audience:** Agents exploring Bridgekit's domain or architectural constraints.

Bridgekit is a single-context repository. Before exploring a behavior or proposing terminology:

1. Read the canonical [`GLOSSARY.md`](../../GLOSSARY.md) for Trigger, Action, Adapter, APP Database, and retry vocabulary.
2. Read the [ADR index](../adr/README.md) and each active ADR relevant to the work.
3. Read the canonical [architecture](../technical/architecture.md), [runtime](../technical/runtime.md), and [webhook](../technical/webhooks.md) documents for verified Current behavior.

Use the glossary's exact terms in issue titles, test names, code, and explanations. Do not drift to its avoided terms. A missing concept is a domain-modeling question, not a reason to invent implementation vocabulary.

If work conflicts with an active ADR, name the conflict explicitly and resolve it before documenting a contradictory Current claim. Historical decisions belong in the [ADR archive](../adr/archive/) and are not Current guidance.
