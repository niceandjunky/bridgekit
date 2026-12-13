# Project Glossary

Use project-specific language consistently in code, documentation, tests, and
operator messages.

## Shared terms

- **APP:** The project's authoritative local database and persistence state.
- **Action:** A durable request to perform one Learning System operation.
- **Canonical Entity:** A project-owned representation independent of a System
  schema.
- **Client Project:** This independently owned TypeScript integration project.
- **Driver:** Client Project code that reads, snapshots, or delivers System
  data.
- **Result:** The durable outcome of attempting an Action.
- **Sync Job:** A scheduled process that reconciles a complete HR System
  snapshot with the Learning System.
- **Trigger:** A durable record accepted from an Event or scheduled occurrence.

## Example business terms

- **Employee:** The canonical business identity maintained by the project.
- **HR System:** The source of employee joins, changes, and current snapshots.
- **Learning System:** The destination that must receive employee lifecycle
  changes.
- **Person:** Shared identity data associated with an Employee.
- **Bootstrap:** The reviewed initial reconciliation before a Sync Job can
  operate normally.
- **Reconciliation:** Comparing the HR System snapshot and Learning System
  evidence to classify records and propose Actions.
- **Unmanaged record:** A destination record that is not controlled by the
  registered Sync Job's policy.

The business names are intentionally System-neutral. Adapter and implementation
directories may contain vendor-oriented details, but user-facing business
guidance must continue to describe the HR System and Learning System.
