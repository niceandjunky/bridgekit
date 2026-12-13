# Project Glossary

Use project-specific language consistently in code, documentation, tests, and
operator messages. Expand this file as the business model becomes concrete.

## Shared terms

- **APP:** The Client Project's authoritative local database and persistence
  state.
- **Action:** A durable request to perform one target operation.
- **Canonical Entity:** A business representation owned by the Client
  Project, independent of an external System schema.
- **Client Project:** This independently owned TypeScript integration project.
- **Driver:** Client Project code that implements a source, snapshot, or
  delivery capability for a System.
- **Result:** The durable outcome of attempting an Action.
- **Sync Job:** A registered scheduled process that reconciles a complete source
  snapshot with a destination System.
- **System:** An external source or destination participating in the
  integration.
- **Trigger:** A durable record that accepted a Webhook or started a scheduled
  occurrence.

## Starter terms

- **Organisation:** A minimal APP Entity with a display name.
- **Person:** A minimal APP Entity storing identity fields and belonging to one
  Organisation.

Do not treat these starter terms as a required production model. Rename,
replace, or extend them with the client after the domain is understood.
