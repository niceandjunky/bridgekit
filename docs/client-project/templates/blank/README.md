# __DISPLAY_NAME__

This standalone Bridgekit Client Project is a blank starter. Its only domain
scaffolding is `Person` and `Organisation`; there are deliberately no
business-specific Events, Webhooks, Sync Jobs, external System connections, or
delivery Drivers.

## Quick start

```bash
cp .env.example .env
npm install
npm run verify
npm start
```

`npm start` serves compiled output. The Engine owns the HTTP listener and
background workers. Stop with `SIGTERM` or `SIGINT`.

The APP Database defaults to `.data/app.db`, and the reviewed migrations run at
startup. Configure another supported database through `.env`.

## Documentation

- [Business context](./docs/business/README.md)
- [Technical extension guides](./docs/technical/README.md)
- [Agent guidance](./docs/agents/README.md)
- [Project decisions](./docs/adr/README.md)
- [Domain terminology](./GLOSSARY.md)

Begin with [Entities](./docs/technical/entities.md). Add Webhooks, Sync Jobs,
and vendor adapters only when the business need is established.

## Configuration and safety

Use `MOCK_OUTBOUND=true` for development and verification. Do not commit
`.env`, databases, credentials, certificates, `dist`, or dependency artifacts.
The selected APP Database is authoritative; moving databases requires a
reviewed backup and restore or transfer plan.

## Verification and ownership

```bash
npm run verify
```

This generated project is independently owned. Its maintainer owns dependency
upgrades, migrations, deployment, and business-specific behavior. Re-running the
initializer is not an automatic migration or documentation refresh mechanism.

For service deployment, use a dedicated operating-system account, protect the
APP Database, provide secrets outside source control, and send `SIGTERM` for a
clean shutdown. The copied starter files retain Apache-2.0 licensing; ownership
and licensing of later additions remain your responsibility.
