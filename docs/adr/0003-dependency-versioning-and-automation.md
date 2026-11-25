# ADR-0003: Dependency Versioning & Automated Updates

> **Audience:** Maintainers responsible for dependency lifecycle and automation.

**Status:** Accepted  
**Date:** 2026-11-21  
**Author:** Copilot  
**Related:** Bridgekit Issue #TBD (Dependency Security & Automation)

---

## Problem

During early development, manual `npm audit` runs reveal outdated, vulnerable transitive dependencies. Manual updates are time-consuming due to inter-related dependency resolution. We need a strategy that:

1. Keeps dependencies current and secure by default
2. Minimizes manual overhead during active development
3. Scales to production-grade governance (stricter, slower updates) when needed
4. Ensures agents (AI and human) generate code against current versions, not training-data cutoff versions

---

## Decision

We adopt a **two-phase dependency governance model**:

### Phase 1: Early Development (Now)

**Version Strategy:**
- Use caret ranges (`^`) for all direct dependencies in `package.json`
- Allows patches and minors; blocks majors (the npm default for new projects)
- Communicates intent clearly: "we move with the ecosystem, within reason"

**Safety Gate:**
- Implement a CI check (`npm audit --audit-level=high`) that **blocks merge** if high-severity vulnerabilities are detected in `node_modules`
- Runs on every push/PR
- Developers manually run `npm update` when convenient or when CI catches a vuln
- Full suite of tests validates each update

**Rationale:**
- Minimal automation overhead (zero daily PRs during quiet development)
- Safety net is always present (CI blocks bad builds)
- Quick turnaround when issues arise (manual update is cheap; tests validate)
- Favors security over pinning: an outdated, hacked dependency is worse than a minor version bump

**Agent Default:**
- When generating code, agents should assume current versions from `package.json` and CLAUDE.md
- If versions feel stale (older than 6 months), agents should suggest a fresh audit

### Phase 2: Production Readiness (Future Conversation)

When transitioning to production:
- Add **Renovate hosted** (Mend) for proactive, automated, batched updates
- Renovate opens PRs weekly with security patches and minors
- Existing CI check validates each Renovate PR (double gate)
- Major versions still require human review
- More frequent updates; strict testing before production deploys
- Policy shifts to: "latest is safer than pinned"

Both phases use the same CI gate; they differ only in *who* runs `npm update` (you in Phase 1, Renovate bot in Phase 2).

---

## Rationale

**Why not pin versions?**
- Early stage doesn't justify pinning overhead
- Unfixed vulnerabilities are a greater risk than breaking changes (which we catch quickly with tests)
- Good test coverage means we can move fast without fear

**Why caret ranges + CI gate, not full automation now?**
- Zero operational overhead: no bot to manage, no account to pay for
- Fits development pace: updates only when you push code or when you notice
- Safe: CI blocks any vulnerable state

**Why Renovate later, not now?**
- Early stage: manual discipline is easy; automation is premature
- Production stage: continuous updates matter more (less downtime for manual cycles)
- Separates concerns: "fast and loose in dev" from "careful and constant in production"

**Why caret and not `latest` or `~`?**
- `^` respects semver contracts: minors are (usually) backward-compatible, majors may break
- Gives agents a clear signal: "we stay reasonably current without accepting every breaking change"
- Early stage can tolerate minors; majors deserve eyeballs

---

## Implementation

### Immediate (Phase 1)

1. **CI Workflow:** Create `.github/workflows/audit.yml`
   - Runs `npm audit --audit-level=high` on every push
   - Blocks PR merge if high-severity vulns found
   - Low noise: only fails when there's actual risk

2. **CLAUDE.md:** Document current versions and generation patterns
   - Agents read this to default to 2026-Nov versions, not training cutoff
   - Explicit "what not to do" section
   - Links to GLOSSARY.md for domain patterns

3. **ADR (this file):** Formalize the decision for future contributors

### Later (Phase 2, before production)

1. **Renovate Setup:** Sign up for Mend hosted
   - Configure `.renovaterc.json` with smart automerge rules
   - Patches auto-merge silently; majors open PRs for review
   - Existing CI gate validates each PR

2. **Policy Review:** Decide on production-stage strictness
   - How fast are we willing to adopt majors?
   - Do we want monthly batching, or continuous?
   - What's our SLA for security patches?

---

## Alternatives Considered

### A. Renovate hosted, now
- **Pros:** Fully automated; "set and forget"
- **Cons:** Extra cost, overhead during quiet development (20 PRs/week), overkill for active-dev pace
- **Verdict:** Deferred to production phase

### B. DIY + CI only, forever
- **Pros:** Zero cost; minimal overhead; we stay in control
- **Cons:** Requires discipline (easy to defer updates); doesn't scale to production (too much manual work)
- **Verdict:** Acceptable for Phase 1; needs Renovate in Phase 2

### C. Pin all versions (no auto-updates at all)
- **Pros:** Predictable; no surprises
- **Cons:** Accumulates debt fast; vulnerable deps linger; harder to onboard later
- **Verdict:** Rejected; incompatible with "latest is safer" principle

---

## Consequences

**Short term:**
- One CI workflow file to add
- One CLAUDE.md update
- Developers run `npm update` manually when needed
- Tests catch breakage instantly

**Medium term:**
- Developers stay conscious of dependency health
- Vulnerabilities are caught within days (not weeks/months)
- Code examples generated by agents default to current APIs

**Long term (production):**
- Transition to Renovate is straightforward (CI gate is already in place)
- Ops overhead shifts from developers to automation
- Faster security patching (patches auto-merge)
- Policy is documented and repeatable

---

## References

- **CLAUDE.md:** Tech Stack & Versioning section
- **GLOSSARY.md:** Domain vocabulary (for agents generating domain code)
- **GitHub:** Dependabot vs Renovate comparison [https://docs.github.com/en/code-security/dependabot](https://docs.github.com/en/code-security/dependabot)
- **Renovate:** Hosted & self-hosted options [https://www.mend.io/renovate/](https://www.mend.io/renovate/)

---

**Last Updated:** 2026-11-21  
**Next Review:** When transitioning to production (~6 months)

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
