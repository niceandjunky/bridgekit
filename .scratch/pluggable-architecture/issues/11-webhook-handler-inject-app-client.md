# 11: Webhook Handler Integration: Inject AppClient

**What to build:**

Enhance the webhook handler to inject AppClient into the adapter context. This allows adapters to query mappings at runtime without modifying the adapter interface contract or existing code paths.

**Blocked by:** 10 (needs AppClient interface)

**Status:** ready-for-agent

- [ ] Update `src/webhooks/handler.ts` (or handler-new.ts, handler.ts) to inject AppClient
- [ ] Modify adapter context to include `{ appClient, targetSystem, ... }` (in addition to existing context fields)
- [ ] AppClient is instantiated at webhook handler startup (once per process, singleton)
- [ ] AppClient can be configured to use concrete or mock implementation (for testing)
- [ ] No breaking changes to existing adapter interface (new fields are additive)
- [ ] Adapters can access appClient: `const learningId = await context.appClient.getMapping('Employee', 5, 'learning')`
- [ ] Webhook handler catches AppClient errors (missing mapping, DB errors) and logs appropriately
- [ ] If AppClient throws, adapter request fails (error logged to Actions table)
- [ ] Unit tests: verify AppClient is injected correctly, mock adapters can access it
- [ ] Integration tests: verify real adapters can query and create mappings via AppClient
