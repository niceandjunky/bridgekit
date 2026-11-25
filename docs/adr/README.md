# Architecture Decision Records (ADRs)

This directory contains **active** Architecture Decision Records that guide current and future development. ADRs document important design decisions, their rationale, tradeoffs, and implications.

## Active ADRs

- **[ADR-0001](./0001-trigger-action-result-event-model.md):** Trigger-Action-Result Event Model & Adapter Registry Pattern
  - Foundational architecture for all event processing and system extensibility
  - Defines core patterns: Trigger, Action, Result, Adapter, Registry
  - Influences all new feature design and adapter implementations

- **[ADR-0002](./0002-sqlite-primary-logging-architecture.md):** Approach 2 — SQLite-Primary Logging Architecture
  - Explains why we log Triggers to SQLite first, then async ship to Core
  - Documents tradeoffs: fast response + resilience vs. eventual consistency
  - Guides implementation of shipping worker, monitoring, disaster recovery

- **[ADR-0003](./0003-dependency-versioning-and-automation.md):** Dependency Versioning & Automated Updates
  - Policy for keeping dependencies current and secure
  - Guidance for agents and contributors generating code

- **[ADR-0004](./0004-webhook-handler-decomposition.md):** Webhook Handler Decomposition
  - Separates synchronous webhook ingestion from asynchronous Trigger processing
  - Establishes RequestOrchestrator, WebhookHandler, TARLogger, and TriggerProcessor ownership

- **[ADR-0005](./0005-pluggable-multi-system-architecture.md):** Pluggable Multi-System Architecture
  - Establishes the centralized mapping ledger and system-pair integration model
  - Defines creation and mutation workflows for multi-system identity resolution

- **[ADR-0006](./0006-async-trigger-processing-and-adapter-preparation.md):** Async Trigger Processing and Identity-Aware Adapter Preparation
  - Clarifies Adapter preparation versus deterministic transformation
  - Defines per-Adapter TAR persistence, delivery, retry, and mapping-creation ownership

## Archived ADRs

Historical ADRs are moved to `./archive/` when they describe completed phases or superseded decisions. They're preserved for context but not referenced in active decision-making.

- **[Archive: ADR-0002](./archive/0002-zellis-phase-1-ingestion.md):** Zellis Phase 1 Ingestion
  - Describes initial Phase 1 scope (webhook ingestion only, before shipping worker)
  - Historical value: explains rationale for starting simple
  - Superseded by: current Approach 2 architecture (ADR-0002)

## Writing New ADRs

When a significant architectural decision needs to be recorded:

1. **Number sequentially** (0004, 0005, etc.)
2. **Use this template:**
   ```markdown
   # ADR-XXXX: [Brief Title]

   **Status:** Proposed | Accepted | Deprecated | Superseded  
   **Date:** YYYY-MM-DD  
   **Authors:** @username  
   **Stakeholders:** Who this affects  

   ---

   ## Problem Statement
   What problem or question does this ADR address?

   ## Solution
   What decision are we making and why?

   ## Tradeoffs & Consequences

   ### Positive
   - ...

   ### Negative / Considerations
   - ...

   ## Alternatives Considered
   - Option A: ...
   - Option B: ...
   - Why we chose this one: ...

   ## Related Documents
   - [architecture.md](../technical/architecture.md)
   - [Other ADR](./0001-trigger-action-result-event-model.md)

   ## Approval & Sign-Off
   - **Architect:** @username (Accepted)
   - **Date Accepted:** YYYY-MM-DD
   ```

3. **Link from related docs** (architecture.md, GLOSSARY.md, etc.)
4. **Archive when superseded** (move to `./archive/`, update this README)

---

**Last Updated:** 2026-11-22  
**Maintainer:** @niceandjunky

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
