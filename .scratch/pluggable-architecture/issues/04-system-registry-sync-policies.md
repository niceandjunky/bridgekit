# 04: System Registry + SYNC_POLICIES: TypeScript Configuration

**What to build:**

Create the hardcoded TypeScript registry that declares all enabled systems and sync policies. This is the control plane for which systems participate in the architecture and how they relate to each other.

**Blocked by:** 03 (needs to understand table schema for validation)

**Status:** ready-for-agent

- [ ] Create `src/systems/registry.ts` with `SYSTEM_REGISTRY` object: `{ app: { type, enabled, description? }, hr: { type, enabled, description? }, ... }`
- [ ] Registry type: `type: 'sqlite' | 'postgres' | 'mysql' | 'mariadb'`, `enabled: boolean`, `description?: string`
- [ ] Export `SYNC_POLICIES` array in same file: `{ source, target, entity, fullCoverage: boolean, exclusive: boolean }`
- [ ] APP system must always be in registry with `enabled: true` (required for all operations)
- [ ] Other systems (HR, Learning, CRM, etc.) can be enabled/disabled per registry
- [ ] Implement validation function: `validateRegistry()` checks all policies reference registered systems, fails fast with clear errors
- [ ] Implement validation function: `validatePolicies()` checks policy fields (fullCoverage, exclusive are boolean)
- [ ] Example registry includes: app (sqlite), hr (postgres), learning (mysql), all enabled
- [ ] Example policies include: HR→Learning (fullCoverage=true, exclusive=true), HR→CRM (fullCoverage=false, exclusive=false)
- [ ] Export both registry and validation functions for use in bootstrap (#6)
- [ ] Unit tests verify registry structure, validation logic, error messages
