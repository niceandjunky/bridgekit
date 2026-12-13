# Generated Client Project Documentation

> **Audience:** Maintainers of the Bridgekit initializer and owners of
> generated Client Projects.

This tree is the canonical source for documentation copied into projects
created by `@niceandjunky/create-bridgekit-project`.

- `common/` is copied into both templates and contains shared root agent
  guidance plus technical, agent, and ADR documentation.
- `templates/blank/` contains the Blank Starter root README, glossary, and
  business context.
- `templates/example/` contains the HR/Learning root README, glossary, and
  business context.
- `manifest.json` names whole folders to copy. The initializer build stages the
  complete tree into its package and the generator composes the common and
  selected template folders.

Generated copies are owned and editable by the project maintainer. The
initializer does not refresh or merge them later and refuses to overwrite an
existing generated documentation file.

Keep reusable client guidance here rather than duplicating it between
templates. Add Engine-only runtime facts to the main technical documentation
and link here only for project-owned extension recipes.
