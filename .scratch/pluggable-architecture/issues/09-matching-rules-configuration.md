# 09: Matching Rules Configuration

**What to build:**

Create per-entity matching rules that determine how reconciliation decides if two records in different systems are the same entity. Matching rules are configurable and enforce high-confidence matching before marking records as MAPPED.

**Blocked by:** 03 (needs entities table definition)

**Status:** ready-for-agent

- [ ] Create `src/systems/app/entities/employee.matching-rules.ts` with matching rules configuration
- [ ] Structure: `export const EmployeeMatchingRules = { fullMatch: ['field1', 'field2'], partialMatch: ['field3'] }`
- [ ] Example: `fullMatch: ['firstName', 'lastName', 'email']` (all three must match for MAPPED)
- [ ] Example: `partialMatch: ['email']` (email alone matches for PENDING_MANUAL_REVIEW)
- [ ] Implement matching logic function: `matchRecords(recordA, recordB, rules) → 'MAPPED' | 'PENDING_MANUAL_REVIEW' | 'UNMAPPED'`
  - Full match: all fields in `fullMatch` array must exactly match (case-sensitive, whitespace-sensitive)
  - Partial match: any field in `partialMatch` array must exactly match
  - No match: neither full nor partial criteria met
- [ ] Loader function: `loadMatchingRules(entity) → MatchingRules` that reads rules per entity, validates against Zod schema
- [ ] Matching rules validation: ensure referenced fields exist in entity Zod schema
- [ ] Unit tests: verify matching logic (exact match, partial match, no match, case-sensitivity, whitespace handling)
- [ ] Tests include edge cases: null values, missing fields, special characters in identifiers
- [ ] Reconciliation worker (#8) uses these rules when creating mappings
