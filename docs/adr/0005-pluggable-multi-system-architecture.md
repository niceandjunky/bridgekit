# ADR-0005: Pluggable Multi-System Architecture with Centralized Mapping Ledger

**Status:** Accepted  
**Date:** 2026-11-23  
**Authors:** @niceandjunky  
**Stakeholders:** Integration developers, operations team, system architects

---

## Problem Statement

Bridgekit currently operates on a **single-system-pair model**: HR → Learning (Phase 1). But real-world scenarios require **many-to-many relationships**:

- A new employee in HR must trigger creates in Learning (LMS), CRM, Finance, Booking, etc.
- These systems may have overlapping but non-identical employee records (some systems have all employees, some have only subset).
- Cross-system identity resolution is non-trivial: "Is the 'Jane Doe' in HR the same as the 'Jane Doe' in Learning?"
- Systems don't share IDs; HR has employee#5, Learning has user#42. We need to map them: HR#5 ↔ Learning#42.

**Specific motivation:** Learning system requires the employee's manager ID, but Learning only knows manager's Learning ID, not HR ID. Before creating the employee in Learning, we must:
1. Establish a **canonical list of all employees** in HR and Learning.
2. **Match them by name/email** to build a mapping ledger.
3. Use that ledger when adapters run (create new employee in Learning with manager's Learning ID, looked up from the ledger).

**Challenges:**
- Making this work for 2+ system pairs without hardcoding adapter logic.
- Handling data quality issues (duplicates, mismatches, missing records) gracefully.
- Enabling future systems (CRM, Finance, etc.) without redesign.
- Keeping APPdatabase provider **swappable** (SQLite for MVP, PostgreSQL/MariaDB for multi-tenant deployments).

---

## Solution: Pluggable Architecture with Centralized APP System

### 1. Core Design Principles

#### **APP System: Mapping Ledger + Schema Authority**
Introduce a mandatory central system (APP) that:
- Holds **all entity-to-entity mappings** (HR#5 ↔ Learning#42).
- **Owns Zod schema definitions** for all transferable fields (which fields flow between systems?).
- **Does NOT persist entity data** (name, email, DOB); only metadata for routing + schema structure.
- Is **always required** (all adapters depend on it).
- Has **database-agnostic connection** (SQLite now, PostgreSQL/MariaDB later without code changes).

#### **System Independence**
- Each system (HR, Learning, CRM, etc.) is self-contained in `src/systems/{name}/`.
- Systems are **pluggable**: .env controls which are enabled.
- Systems are **schema-agnostic**: each defines its own entity models (via Zod); APP doesn't duplicate them.

#### **Bidirectional Polling + Reconciliation**
- **Polling workers** periodically fetch *all* records from each system (source of truth for "what exists").
- **Reconciliation workers** run after polling, comparing unmapped records and creating high-confidence mappings.
- **Adapters run on webhooks** (immediate reactions) *independently* of polling/reconciliation.

#### **Adapter Patterns: Creation vs. Mutation**
- **Creation adapters** (new record in HR → create in Learning): look up referenced entities (manager must be pre-mapped), create new record, store new mapping.
- **Mutation adapters** (record updated in HR → update in Learning): look up existing mapping, verify referenced entities mapped, update record.

#### **Sync Policies: Per-System-Pair Contracts**
- Each system pair has a **sync policy** defining: "Must source have *all* target's entities? Can target have entities outside source?"
- Example: HR→Learning requires `fullCoverage=true, exclusive=true` (Learning has *exactly* HR's employees).
- Example: HR→CRM allows `fullCoverage=false, exclusive=false` (CRM has subset of HR + other customers).
- Reconciliation validates policies; adapters remain policy-agnostic (always fail on missing mapping).

---

### 2. Data Model

#### **New Tables in APP**

```sql
-- Systems registry
systems (id, name, type, enabled, created_at)

-- Entity type definitions
entities (id, name, zod_schema, created_at)

-- Identity mappings (HR#5 ↔ Learning#42)
mappings (
  id, entity_id, system_id, internal_id, external_id, identifier,
  state (UNMAPPED|PENDING_MANUAL_REVIEW|MAPPED|ARCHIVED),
  created_at, updated_at,
  UNIQUE(entity_id, system_id, internal_id, external_id)
)

-- Raw polling data
sync_logs (
  id, system_id, entity_id, external_id, identifier, payload (JSON),
  sync_run_id, reconciliation_state, reconciled_at, created_at,
  UNIQUE(system_id, entity_id, external_id, sync_run_id)
)

-- Polling run audit trail
polling_runs (id, system_id, entity_id, started_at, completed_at, record_count, error_message, status)

-- Reconciliation run audit trail
reconciliation_runs (
  id, source_system_id, target_system_id, entity_id,
  started_at, completed_at,
  matched_count, unmapped_count, pending_manual_review_count,
  status (RUNNING|SUCCESS|PARTIAL), policy_satisfied, status_message
)
```

#### **Existing TAR Tables (Enhanced)**
- `actions` table adds `status` column: `PENDING | FAILED | PROCESSING`; Results own delivery outcome.
- Records stuck in `PROCESSING` with `updated_at > X seconds ago` require manual review.

---

### 3. Workflows

#### **Polling Workflow**
```
[ Bree Scheduler ] (every 6 hours for HR, every 1 hour for Learning, etc.)
        ↓
[ Polling Worker ]
  1. Connect to external system (HR database, Learning API, etc.)
  2. Fetch all records (or records modified since last sync)
  3. For each record, extract `identifier` fields per entity Zod schema
  4. Write to sync_logs table with unique sync_run_id
  5. Log to polling_runs: success/failure, record count
        ↓
[ APP sync_logs table ]
(raw polling data, ready for reconciliation)
```

#### **Reconciliation Workflow**
```
[ Bree Scheduler ] (every 24 hours)
        ↓
[ Reconciliation Worker ] (per sync policy)
  1. Read unmapped sync_logs from two systems (e.g., HR and Learning)
  2. For each policy { source, target, entity, fullCoverage, exclusive }:
     a. Apply matching rules per entity (name + email must match, or email only, etc.)
     b. Create MAPPED mappings for high-confidence matches
     c. Create PENDING_MANUAL_REVIEW for partial matches
     d. Categorize unmapped: orphaned_in_source | orphaned_in_target | unmatchable
     e. Run completeness check: validate policy is satisfied
  3. Log to reconciliation_runs: matched count, unmapped count, policy_satisfied
        ↓
[ APP mappings table ]
(identity links ready for adapter queries)
```

#### **Adapter Workflow (Creation)**
```
[ Webhook: HR employee#5 created ]
        ↓
[ Creation Adapter ]
  1. Query AppClient for manager's mapping (manager#7 → Learning#?)
     If not found → ERROR (manager not synced yet; force reconciliation upfront)
  2. Call Learning API to create new employee (with manager's Learning ID)
  3. Receive external_id (Learning user#42)
  4. Call appClient.createMapping(Employee, 5, learning, 42)
  5. Log Action + Result to TAR
        ↓
[ APP mappings table ]
(new mapping stored: HR#5 ↔ Learning#42)
```

#### **Adapter Workflow (Mutation)**
```
[ Webhook: HR employee#5 updated (name changed) ]
        ↓
[ Mutation Adapter ]
  1. Query AppClient for employee's mapping (employee#5 → Learning#?)
     If not found → ERROR (employee doesn't exist in target)
  2. Query AppClient for manager's mapping (manager#7 → Learning#?)
     If not found → ERROR (manager not mapped)
  3. Call Learning API to update employee (using external_id from mapping)
  4. Log Action + Result to TAR
        ↓
[ No new mapping created ]
(mapping already exists; just verified and used)
```

---

### 4. Configuration

#### **System Registry (Hardcoded in TypeScript)**
```typescript
// src/systems/registry.ts
export const SYSTEM_REGISTRY = {
  app: { 
    type: 'sqlite', 
    enabled: true,
    description: 'Central mapping ledger' 
  },
  hr: { 
    type: 'postgres', 
    enabled: true,
    description: 'HR system (Zellis)'
  },
  learning: { 
    type: 'mysql',
    enabled: true,
    description: 'Learning LMS'
  },
  crm: {
    type: 'mysql',
    enabled: false,
    description: 'CRM system'
  }
};
```

#### **Sync Policies**
```typescript
// In same file or separate config
export const SYNC_POLICIES = [
  { 
    source: 'hr', 
    target: 'learning', 
    entity: 'Employee',
    fullCoverage: true,
    exclusive: true
  },
  {
    source: 'hr',
    target: 'crm',
    entity: 'Employee',
    fullCoverage: false,
    exclusive: false
  }
];
```

#### **Matching Rules (Per Entity)**
```typescript
// src/systems/app/entities/employee.matching-rules.ts
export const EmployeeMatchingRules = {
  fullMatch: ['firstName', 'lastName', 'email'],    // All must match → MAPPED
  partialMatch: ['email']                            // Any one matches → PENDING_MANUAL_REVIEW
};
```

#### **Environment Variables**
```env
# APP (always required)
APP_DB_TYPE=sqlite
APP_DB_CONNECTION=./data/app.db

# HR
HR_DB_TYPE=postgres
HR_DB_CONNECTION=postgresql://...
HR_POLL_INTERVAL_MINUTES=360

# Learning
LEARNING_DB_TYPE=mysql
LEARNING_DB_CONNECTION=mysql://...
LEARNING_POLL_INTERVAL_MINUTES=60

# Optional: CRM (disabled for now)
# CRM_DB_TYPE=mysql
# CRM_DB_CONNECTION=...
```

---

### 5. Operational Guarantees

#### **Polling Idempotency**
- Each polling run gets a unique `sync_run_id`.
- `UNIQUE(system_id, entity_id, external_id, sync_run_id)` prevents duplicate rows if polling crashes mid-run.
- If polling crashes and restarts, it fetches all records again; the UNIQUE constraint prevents duplicates.

#### **Reconciliation Safety**
- Reconciliation reads *unmapped* sync_logs and attempts to match.
- High-confidence matches → `state = MAPPED` (100% confidence).
- Partial matches → `state = PENDING_MANUAL_REVIEW` (0–99% confidence).
- No automatic data modification; reconciliation only reads and writes mappings.

#### **Adapter Fail-Fast**
- Creation adapters: missing referenced mapping → ERROR (force reconciliation upfront).
- Mutation adapters: missing primary mapping → ERROR (entity must exist in target).
- Adapters never silently skip or create records outside their scope.

#### **Graceful Degradation (per existing ADRs)**
- Webhooks always return 202 (accepted), even if downstream systems unavailable.
- Failed adapters are represented by durable Result states and retried by Trigger processing when retryable.
- If APP unavailable: return 503 (all operations depend on APP).
- If other systems unavailable: accept Trigger, adapt will retry.

#### **Indeterminate State Handling**
- TAR `actions.status` can be `PENDING | PROCESSING | SUCCESS | FAILED`; Action Delivery owns the current Result and append-only attempt history.
- Records stuck in `PROCESSING` with `updated_at > X seconds` require manual review (worker crashed).
- Trigger processing retries eligible local retry state and does not expose a management override route.

---

## Consequences

### **Positive:**
1. **Extensibility:** Adding System D (CRM) = register in SYSTEM_REGISTRY + create `src/systems/crm/` folder + define adapters. No changes to existing adapters.
2. **Data quality upfront:** Polling + reconciliation happen *before* adapters run, forcing data quality issues to surface early.
3. **Multi-system support:** Handles HR→Learning, HR→CRM, Learning→Finance, etc. in a consistent way.
4. **Operational visibility:** Polling runs, reconciliation runs, and mapping states are queryable; operators see exactly what's synced.
5. **Database flexibility:** APP connection type can change (SQLite to PostgreSQL) without touching adapter code.

### **Tradeoffs:**
1. **Operational complexity:** More workers (polling + reconciliation), more state to manage, more audit tables.
2. **Eventual consistency:** Adapters don't run until polling + reconciliation complete. If HR webhook arrives before Learning is synced, adapter may fail.
3. **Manual reconciliation (MVP):** No UI for resolving PENDING_MANUAL_REVIEW mappings; users must fix data in source systems + re-run polling.
4. **Learning curve:** Developers must understand polling, reconciliation, sync policies, and adapter patterns. ADR + GLOSSARY + skills docs required.

### **Mitigations:**
1. **Bootstrap.ts automates orchestration:** Validation, worker startup, error handling all centralized.
2. **Polling + reconciliation are independent and fast:** Default 6-hour poll + 24-hour reconciliation; tunable per system/policy.
3. **Manual data fixing in sources:** Users understand they own data quality; external systems are source of truth.
4. **Comprehensive skills/docs:** Domain-modeling + ADR + GLOSSARY + agent skills make this teachable.

---

## Assumptions & Future Decisions (Deferred)

### **MVP Scope (This ADR):**
- Single-entity flows (create/update Employee; don't chain Employee → Manager → Department).
- Static schemas (no schema versioning or migrations during runtime).
- Manual orphan resolution (operator fixes data in source, next polling/reconciliation run auto-heals).
- No lazy-provisioning (missing referenced entities cause adapter failure; don't auto-create in target).
- Queryable observability only (no real-time dashboards or alerts yet).

### **Future Iterations:**
- **Multi-entity orchestration:** Create Order that references Customer + Product; handle dependency chains.
- **Cyclic flows:** HR → Learning → HR (handle circular dependencies).
- **Schema versioning:** Support old records (before field existed) reconciling against new records.
- **Lazy-provisioning:** Adapters can auto-create missing referenced entities (requires async coordination).
- **UI for manual reconciliation:** Dashboard to download/upload CSV, resolve PENDING_MANUAL_REVIEW mappings.
- **Real-time observability:** Dashboards, alerts on policy violations, webhooks on sync completeness.

---

## Related Documents

- **GLOSSARY.md:** New terms (Mapping Ledger, Sync Log, Polling Worker, Reconciliation Worker, Sync Policy, Matching Rules, Creation Adapter, Mutation Adapter, AppClient).
- **ADR-0001:** Trigger-Action-Result event model (foundation for this ADR).
- **ADR-0002:** SQLite primary logging architecture (APP uses similar durability guarantees).
- **ADR-0004:** Webhook handler decomposition (adapters unchanged; TAR layer enhanced with PROCESSING state).

---

## Sign-off

**Author:** @niceandjunky  
**Date:** 2026-11-23  
**Status:** Accepted

---

## Appendix: Design Tree Summary (Grilling Session Q1-Q40)

This ADR consolidates 40 decision points across 8 rounds of grilling (domain-modeling skill):

| Round | Questions | Topic |
|-------|-----------|-------|
| **1** | Q1-Q5 | APP role, MikroORM vs. SQL, system registry, polling contract, schema scope |
| **2** | Q6-Q10 | Reconciliation logic, error boundaries, idempotency, system registry, testing |
| **3** | Q11-Q15 | Polling worker contract, reconciliation state machine, adapter lifecycle, DB schema, manual override |
| **4** | Q16-Q20 | Sync policies (configurable per pair), reconciliation matching, AppClient interface, lazy-provisioning (defer), orphan handling (defer), registry structure |
| **5** | Q21-Q25 | Sync policy declaration, completeness check, categorizing unmapped records, adapter behavior per policy, bootstrap orchestration |
| **6** | Q26-Q32 | Adapter mode declaration (infer from event), mapping creation lifecycle, creation adapter idempotency, mutation adapter failure, Action/Mapping schema, testing strategy |
| **7** | Q33-Q40 | Table schemas, polling idempotency, matching rules definition, TAR indeterminate states (PROCESSING), webhook handler, system availability, polling/webhook independence, observability (queryable) |
| **8** | Q41 | Completion check: scope clear, future iterations identified |

**Frontier is now empty.** All major decisions locked; MVP scope defined; future iterations identified.
