# Bridgekit

Bridgekit is a webhook ingestion and integration middleware for multi-system workflows. It validates CloudEvents, persists Trigger-Action-Result (TAR) records in the authoritative APP Database, transforms source events through registered Adapters, and delivers destination-specific Actions asynchronously.

## Key behavior

- Fastify exposes only health and webhook routes.
- The APP Database is the authoritative store for Triggers, Actions, Results, mappings, and retry state.
- SQLite is the Current APP Database driver; other drivers are Planned.
- Bree workers process pending Triggers and clean expired local records.
- `MOCK_OUTBOUND=true` simulates successful external delivery without outbound HTTP calls.

See [GLOSSARY.md](./GLOSSARY.md), [technical architecture](./docs/technical/architecture.md), and [runtime behavior](./docs/technical/runtime.md).

## Installation

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm install
```

## Configuration

Copy the example environment file:

```bash
cp .env.example .env
```

Important runtime settings:

| Variable | Default | Purpose |
| --- | --- | --- |
| `APP_DB_DRIVER` | `sqlite` | APP Database driver; only SQLite is Current |
| `APP_DB_CONNECTION` | Required | SQLite APP Database path |
| `HR_DB_CONNECTION` | Required | HR system database connection |
| `LEARNING_DB_CONNECTION` | Required | Learning system database connection |
| `HR_WEBHOOK_SECRET` | — | HR HMAC secret when `HMAC_VERIFY=true` |
| `HMAC_VERIFY` | `true` | Require valid webhook signatures |
| `PORT` | `3000` | Fastify port |
| `PROCESSING_INTERVAL_MS` | `10000` | Trigger processing interval |
| `TRIGGER_PROCESSING_MAX_ATTEMPTS` | `5` | Whole-stage retry cap for Trigger Processing |
| `ACTION_DELIVERY_MAX_ATTEMPTS` | `5` | Independent retry cap per Action |
| `CLEANUP_INTERVAL_MS` | `3600000` | APP record cleanup interval |
| `RETENTION_DAYS` | `30` | Uniform retention for authoritative APP records |
| `MOCK_OUTBOUND` | `false` | Simulate external target delivery |
| `LEARNING_API_URL` | — | Learning delivery endpoint |
| `LEARNING_API_TOKEN` | — | Learning delivery credential |

Production outbound delivery requires Learning credentials unless `MOCK_OUTBOUND=true`.

## Running

```bash
npm run dev
```

Health:

```bash
curl http://localhost:3000/health
```

The registered HTTP route families are:

- `GET /health`
- `POST /webhooks/:system/:event`

There is no action-management HTTP endpoint.

## Send a webhook

```bash
curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H 'Content-Type: application/json' \
  -d '{
    "specversion": "1.0",
    "type": "com.example.hr.employee.joined",
    "source": "https://example.com/hr",
    "id": "test-event-123",
    "data": {"employeeId": "emp123"}
  }'
```

When `HMAC_VERIFY=true`, include a valid `x-zip-signature` header.

## APP Database

Webhook ingestion writes a pending Trigger synchronously, and the processing worker later writes the complete set of destination Actions and their Results. No external Core ledger is contacted or backfilled.

The default direct-initialization path is `.data/app.db`; production startup uses `APP_DB_DRIVER` and `APP_DB_CONNECTION`. `APP_DB_DRIVER=sqlite` is the only Current selection. PostgreSQL, MySQL, and MariaDB are Planned and fail configuration validation without opening or migrating their configured connection.

Inspect a configured SQLite database with:

```bash
./scripts/query-buffer.sh
```

Useful queries:

```sql
SELECT id, source_system, event_type, status, created_at
FROM triggers
ORDER BY created_at DESC
LIMIT 10;

SELECT transaction_id, action_index, target_system, status
FROM actions;

SELECT transaction_id, action_index, status, http_status
FROM results;
```

Migration 12 removes legacy Core shipping timestamps while retaining existing Trigger, Action, Result, mapping, and retry data. It does not contact an external service.

## Retention and backup

`RETENTION_DAYS` applies uniformly to authoritative APP records. Cleanup deletes an expired Trigger with its related Actions and Results in one transaction.

Back up the configured APP Database after stopping the application:

```bash
cp .data/app.db .data/app.db.backup.$(date +%Y%m%d-%H%M%S)
```

Restore by replacing the database while Bridgekit is stopped. Pending migrations run at the next startup.

## Testing

```bash
MOCK_OUTBOUND=true npx vitest run src/env.test.ts
MOCK_OUTBOUND=true npx vitest run src/db/migrations.test.ts
MOCK_OUTBOUND=true npx vitest run src/__tests__/pluggable-architecture.e2e.test.ts
npm run type-check
npm run lint
```
