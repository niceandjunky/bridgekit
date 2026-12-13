# Agent Guidance

Start with [the agent documentation](./docs/agents/README.md). It maps this
project's behavior, terminology, and verification surfaces.

When changing this project:

1. identify the Client Project-owned contribution before changing Engine or
   Baseline behavior;
2. preserve the Trigger -> Action -> Result lifecycle;
3. keep outbound work behind `MOCK_OUTBOUND=true` during verification;
4. run `npm run verify` before considering a change complete; and
5. update the business, technical, and glossary pages affected by the change.

This project is independently owned. Re-running the initializer is not an
upgrade or migration mechanism.
