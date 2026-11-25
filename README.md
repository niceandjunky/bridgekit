# Bridgekit

Bridgekit is a webhook ingestion and integration runtime. It validates CloudEvents, stores authoritative Trigger-Action-Result (TAR) records in the APP Database, prepares destination Actions through registered Adapters, and delivers those Actions asynchronously.

## Current behavior

- Fastify exposes only `GET /health` and `POST /webhooks/:system/:event`.
- The only registered business flows are HR `new-employee-joins` and `employee-updated` to Learning.
- The APP Database is the authoritative store for Triggers, Actions, Results, mappings, and retry state.
- SQLite is the Current APP Database driver. PostgreSQL, MySQL, and MariaDB are Planned driver options and currently fail configuration validation.
- Bree runs separate Trigger Processing, Action Delivery, and cleanup workers.
- `MOCK_OUTBOUND=true` simulates external delivery after an Action is durable.

## Documentation

- Business: [overview](./docs/business/overview.md) and [HR webhook example](./docs/business/webhooks.md)
- Technical: [architecture](./docs/technical/architecture.md), [runtime](./docs/technical/runtime.md), [webhooks](./docs/technical/webhooks.md), and [walkthrough](./docs/technical/webhooks-walkthrough.md)
- Decisions: [architecture decision records](./docs/adr/README.md)
- Terminology: [glossary](./GLOSSARY.md)
- Agent guidance: [documentation index](./docs/README.md)

## Installation

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm install
```

## Configuration

Copy `.env.example`, then configure the runtime:

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_DB_DRIVER` | `sqlite` | APP Database driver; only SQLite is Current |
| `APP_DB_CONNECTION` | Required | SQLite APP Database path |
| `HR_DB_CONNECTION` | Required | HR system connection string validated at bootstrap |
| `LEARNING_DB_CONNECTION` | Required | Learning system connection string validated at bootstrap |
| `HR_WEBHOOK_SECRET` | Required when `HMAC_VERIFY=true` | Current HMAC secret for `hr` webhooks |
| `HMAC_VERIFY` | `true` | Enable HMAC-SHA256 verification |
| `PORT` | `3000` | Fastify port |
| `PROCESSING_INTERVAL_MS` | `10000` | Trigger Processing and Action Delivery worker interval |
| `TRIGGER_PROCESSING_MAX_ATTEMPTS` | `5` | Trigger Processing retry cap |
| `ACTION_DELIVERY_MAX_ATTEMPTS` | `5` | Per-Action delivery retry cap |
| `STUCK_THRESHOLD_SECONDS` | `300` | Reserved configuration; not currently consumed by a runtime check |
| `CLEANUP_INTERVAL_MS` | `3600000` | APP record cleanup interval |
| `RETENTION_DAYS` | `30` | Uniform retention for expired Trigger histories |
| `MOCK_OUTBOUND` | `false` | Simulate external delivery |
| `LEARNING_API_URL` | Required in real production outbound mode | Learning base URL |
| `LEARNING_API_TOKEN` | Required in real production outbound mode | Learning bearer token |

Production outbound mode requires both Learning API settings unless `MOCK_OUTBOUND=true`. `HMAC_VERIFY=true` requires one `HR_WEBHOOK_SECRET`; comma-separated rotation and per-system secret variables are not implemented.

## Run and inspect

```bash
npm run dev
curl http://localhost:3000/health
```

Send a webhook:

```bash
curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H 'Content-Type: application/json' \
  -d '{
    "specversion": "1.0",
    "type": "com.example.hr.employee.joined",
    "source": "https://example.com/hr",
    "id": "test-event-123",
    "data": {
      "employeeId": "emp123",
      "firstName": "Jane",
      "lastName": "Doe",
      "email": "jane.doe@example.com"
    }
  }'
```

The example must run with `HMAC_VERIFY=false` or include a valid `x-zip-signature`.

The webhook route accepts a valid CloudEvent for any path values. Acceptance alone does not mean a business integration is registered: only the two HR-to-Learning routes listed above currently create Actions. Other accepted routes complete Trigger Processing with zero Actions.

## APP Database

The configured APP Database is authoritative. Webhook ingestion writes a pending Trigger before returning `202`; Trigger Processing later atomically creates the complete Action set; Action Delivery independently calls the target and records Results.

The default development initialization path is `.data/app.db`. Startup uses `APP_DB_CONNECTION`. PostgreSQL, MySQL, and MariaDB are Planned; selecting one is a configuration error.

Migration 12 removed obsolete Core shipping metadata while preserving existing TAR, mapping, and retry records. Bridgekit does not contact, replicate to, or backfill an external Core service.

Inspect a SQLite database with `./scripts/query-buffer.sh`.

## Retention

`RETENTION_DAYS` applies to expired Trigger histories. Cleanup deletes related Results, delivery-attempt rows, Actions, and finally the Trigger in one transaction.

Back up the configured APP Database while Bridgekit is stopped:

```bash
cp .data/app.db .data/app.db.backup.$(date +%Y%m%d-%H%M%S)
```

Pending migrations run at the next startup.

## Verification

```bash
MOCK_OUTBOUND=true npx vitest run src/env.test.ts
MOCK_OUTBOUND=true npx vitest run src/db/migrations.test.ts
MOCK_OUTBOUND=true npx vitest run src/__tests__/pluggable-architecture.e2e.test.ts
npm run type-check
npm run lint
```
