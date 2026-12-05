# ADR-0011: Reusable Package Genericity

> **Audience:** Maintainers contributing to or publishing the Engine and
> Baseline packages.

**Status:** Accepted  
**Date:** 2026-12-03  
**Authors:** @niceandjunky, Copilot  
**Related:** ADR-0009, ADR-0012

## Context

ADR-0009 separates Engine runtime mechanics, Baseline transport capabilities,
Client Project business contributions, and vendor Drivers. The physical package
boundary removes concrete imports, but an import rule alone does not prevent
Client Project or vendor knowledge from returning as copied values, comments,
tests, fixtures, documentation, metadata, or generated-package inputs.

The reusable packages must remain useful to Client Projects that define a
different domain, System, Canonical Entity, Event Type, or vendor. Generic
domain-shaped contracts are valid reusable package content when callers supply
the concrete values through the public contribution seam.

## Decision

The committed trees of `packages/engine` and `packages/baseline` are reusable
package scope. They may contain generic domain-shaped contracts and runtime
mechanics, including names, schemas, storage slots, registries, and
orchestration hooks whose concrete values are supplied by a Client Project.

Reusable package scope must not contain declarations, values, branches,
examples, fixtures, imports, or diagnostics for one Client Project, business
domain, System, Canonical Entity, Event Type, or vendor. Concrete contributions
belong to the Client Project; vendor implementation details belong to its Driver
packages. This restriction applies to production code, tests, documentation,
package metadata, and committed generated-package inputs.

An automated package-genericity check scans every tracked file in the two
package trees, case-insensitively, for the following forbidden whole words:
`person`, `employee`, `hr`, `learning`, `zellis`, and `cornerstone`. It reports
file, line, and column locations and permits incidental substrings such as
`throws` and `thread`. The check is a regression gate, not a replacement for
review of non-word-level coupling.

The Engine owns generic persistence and enforcement of a registered Bootstrap
Policy. A Client Project declares the policy on its Sync Schedule Definition and
contributes the domain-specific Sync Bootstrap activation process. This does not
make the concrete policy target or activation behavior Engine-owned. ADR-0012
defines the Current lifecycle boundary; archived ADR-0010 remains historical
evidence for an earlier concrete process decision.

## Consequences

- Reusable packages can expose generic contracts without embedding concrete
  integration examples.
- Package tests and documentation must use synthetic System, entity, event, and
  vendor values.
- A package-genericity failure blocks architecture verification and package
  publication.
- New concrete terminology requires a review of whether its defining
  contribution belongs in a Client Project or vendor Driver.
- ADR-0009 remains the package ownership decision, while ADR-0012 defines the
  accepted Engine-owned Sync lifecycle.
- [Archived ADR-0010](./archive/0010-poll-and-sync-process.md) preserves the
  prior Poll & Sync design as historical context.

## Verification

Verification:

- `npm run package:genericity`;
- focused matcher and CLI-fixture Vitest coverage;
- `npm run architecture:check`;
- package tests, package builds, type-check, lint, and the concrete Client
  Project bootstrap activation/resume flow.
