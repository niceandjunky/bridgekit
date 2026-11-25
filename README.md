# Bridgekit

Bridgekit is a webhook ingestion and fallback buffering middleware that sits between your SaaS applications and a central audit ledger. It accepts CloudEvents v1.0 webhooks, logs Triggers to Core MCP with SQLite fallback, transforms payloads through an extensible Adapter registry, and ensures reliable delivery across your integration landscape.

## Overview

Bridgekit is a webhook ingestion + fallback buffering middleware. It accepts CloudEvents v1.0 webhooks, logs Triggers to Core MCP with SQLite fallback, transforms data through a registry-based Adapter pattern, and maintains an immutable transactional log in Core via the Model Context Protocol (MCP). Every transaction follows the **Trigger-Action-Result (TAR)** pattern, with built-in resilience for Core outages and idempotent event handling.

**Key Features:**
- **CloudEvents v1.0 Compliance:** Standardized webhook format with HMAC-SHA256 signature validation
- **Core MCP Integration:** Immutable audit logging with automatic fallback buffering
- **Adapter Registry:** Pure, composable transformation functions for multi-system routing
- **Background Polling:** Scheduled workers via Bree for continuous data synchronization
- **Offline Resilience:** SQLite buffer with automatic flush when Core becomes reachable again
- **Type Safety:** Full TypeScript with Zod validation on all payloads

For comprehensive architecture details, see [docs/technical/architecture.md](./docs/technical/architecture.md).

## Documentation

- [Business overview](./docs/business/) — Product scenarios and end-to-end business flows
- [Technical documentation](./docs/technical/) — Architecture, operations, integration, and developer guides
- [Architecture Decision Records](./docs/adr/) — Historical and active architectural decisions
- [Agent guidance](./docs/agents/) — Repository workflow and implementation instructions for AI agents
- [Glossary](./GLOSSARY.md) — Shared domain and implementation terminology

## Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/niceandjunky/bridgekit.git
cd bridgekit
npm install
```

## Quick Start

Start the development server:

```bash
npm run dev
```

Verify the server is running:

```bash
curl http://localhost:3000/health
```

You should see:
```json
{"status":"ok"}
```

## Environment Variables

Configure Bridgekit via environment variables. Copy `.env.example` to `.env` and adjust for your setup:

```bash
cp .env.example .env
```

| Variable | Type | Default | Description | Required |
|----------|------|---------|-------------|----------|
| `HMAC_VERIFY` | `boolean` | `false` | Enable/disable HMAC-SHA256 signature validation on webhooks | No |
| `HR_WEBHOOK_SECRET` | `string` | — | HMAC secret for signature validation from the HR system (required if `HMAC_VERIFY=true`) | Conditional |
| `CORE_MCP_URL` | `string` | — | Core MCP server URL for audit logging (deprecated, use `SHIPPING_URL`) | No |
| `PORT` | `number` | `3000` | Fastify server port | No |
| `NODE_ENV` | `string` | `development` | Runtime environment (`development`, `production`, `test`) | No |
| `SHIPPING_URL` | `string` | — | URL endpoint for shipping logs to Core (e.g., `http://core:9000/rpc`) | No |
| `SHIPPING_SECRET` | `string` | — | Secret key for shipping endpoint authentication | No |
| `SHIPPING_INTERVAL_MS` | `number` | `60000` | How often the shipping worker polls for unshipped logs (milliseconds) | No |
| `PROCESSING_INTERVAL_MS` | `number` | `10000` | How often the processing worker claims pending Triggers and runs their Adapters (milliseconds) | No |
| `SHIPPING_DRIVER` | `string` | `mcp_rpc` | Driver for shipping logs: `mcp_rpc` or mock driver | No |
| `RETENTION_DAYS_SHIPPED` | `number` | `7` | How many days to keep logs after they ship to Core | No |
| `RETENTION_DAYS_UNSHIPPED` | `number` | `30` | How many days to keep logs that haven't shipped yet | No |

**Example `.env` for local development:**

```
HMAC_VERIFY=false
HR_WEBHOOK_SECRET=test-webhook-secret-12345
PORT=3000
NODE_ENV=development
SHIPPING_INTERVAL_MS=60000
```

**Example `.env` for production:**

```
HMAC_VERIFY=true
HR_WEBHOOK_SECRET=<strong-random-secret>
RECRUITMENT_WEBHOOK_SECRET=<strong-random-secret>
PORT=3000
NODE_ENV=production
SHIPPING_URL=https://core.example.com/rpc
SHIPPING_SECRET=<shipping-auth-secret>
SHIPPING_INTERVAL_MS=60000
RETENTION_DAYS_SHIPPED=7
RETENTION_DAYS_UNSHIPPED=30
```

## Architecture: Trigger Logging & Shipping

Bridgekit uses a **two-phase logging model** (Approach 2):

1. **Phase 1 (Synchronous):** Webhooks are logged to local SQLite immediately. Fastify returns `202 Accepted` to the sender without waiting for Core.
2. **Phase 2 (Asynchronous):** A background shipping worker runs periodically and ships unshipped logs to Core via RPC. If Core is unreachable, logs buffer locally until it recovers.

**Benefits:**
- ✅ **Fast Response:** No network latency on webhook ingestion.
- ✅ **Core Resilience:** Service continues if Core is temporarily unavailable.
- ✅ **Causality:** Logs ship in FIFO order, preserving event causality.
- ✅ **Idempotent:** Automatic deduplication if logs are shipped twice.

**Monitoring the Shipping Backlog:**

Check how many logs are waiting to be shipped:

```bash
./scripts/query-buffer.sh
# Then: SELECT COUNT(*) FROM triggers WHERE shipped_to_core_at IS NULL;
```

If the count grows and stays >100 while `SHIPPING_URL` is set, the shipping worker may be blocked (Core unreachable, network error, or worker crashed). Check logs:

```bash
# Look for shipping worker errors
npm run dev | grep -i shipping
```

**Troubleshooting Shipping Failures:**

| Symptom | Cause | Fix |
|---------|-------|-----|
| Backlog grows, `shipped_to_core_at` stays NULL | Core unreachable | Verify `SHIPPING_URL` is correct; check Core health |
| Shipping worker never runs | Worker crashed or not started | Restart app: `npm run dev` |
| Logs shipped but `shipped_to_core_at` not updated | Database issue | Check SQLite database permissions; ensure WAL mode is enabled |
| Logs disappear before reaching Core | Retention cleaning too aggressive | Increase `RETENTION_DAYS_UNSHIPPED` |

**Disaster Recovery: Backup & Restore**

The SQLite database (`.data/core-fallback.db`) is the authoritative store for all Triggers. Back it up regularly:

```bash
# Backup the database (safe with WAL mode)
cp .data/core-fallback.db .data/core-fallback.db.backup.$(date +%Y%m%d-%H%M%S)

# Keep the backup in a safe location (cloud storage, etc.)
```

**Restore procedure:**
1. Stop the application.
2. Replace `.data/core-fallback.db` with your backup.
3. Restart the application.
4. Shipping worker will resume shipping any unshipped logs (idempotent, safe).

**Performance Tuning:**

- **Increase `SHIPPING_INTERVAL_MS`** if the shipping worker is too aggressive and hammering Core (e.g., set to `300000` for 5 minutes).
- **Decrease `SHIPPING_INTERVAL_MS`** if logs are piling up and you need faster shipping (minimum recommended: `30000` for 30 seconds).
- **Tune `RETENTION_DAYS_SHIPPED` and `RETENTION_DAYS_UNSHIPPED`** based on your compliance and storage requirements.

## Sending Test Webhooks

Bridgekit accepts CloudEvents v1.0 webhooks. For comprehensive webhook testing, routing, and integration documentation, see the **[Webhook Architecture Guide](./docs/technical/webhooks.md)**.

To quickly test webhooks locally:

```bash
# Start the server
npm run dev

# In another terminal, send a test webhook
curl -X POST http://localhost:3000/webhooks/hr/new-employee-joins \
  -H "Content-Type: application/json" \
  -d '{
    "specversion": "1.0",
    "type": "com.example.hr.employee.joined",
    "source": "https://example.com/hr",
    "id": "test-event-123",
    "data": {"employeeId": "emp123"}
  }'
```

The guide includes helper scripts, manual curl examples, and troubleshooting for both signed and unsigned webhooks.

## Querying the SQLite Database

Bridgekit maintains a local SQLite database (`.data/core-fallback.db`) as the **primary authoritative store for all Triggers**. All logged events are persisted here before being shipped to Core. Query it using the helper script:

```bash
./scripts/query-buffer.sh
```

This opens an interactive SQLite shell with helpful query examples. The database contains:
- **triggers**: Raw incoming webhooks, logged synchronously on ingestion
- **dedup_cache**: Duplicate-detection cache for idempotent replay
- **actions**: (Future) Transformed work units
- **results**: (Future) Delivery outcomes

### Essential Queries

**List all logged triggers (most recent first):**

```sql
SELECT id, source_system, event_type, created_at, shipped_to_core_at FROM triggers ORDER BY created_at DESC LIMIT 10;
```

**Count triggers by shipping status:**

```sql
SELECT 
  CASE WHEN shipped_to_core_at IS NULL THEN 'unshipped' ELSE 'shipped' END AS status,
  COUNT(*) AS count
FROM triggers
GROUP BY status;
```

**Check for shipping backlog (unshipped triggers older than 5 minutes):**

```sql
SELECT COUNT(*) AS backlog_count FROM triggers 
WHERE shipped_to_core_at IS NULL 
AND created_at < datetime('now', '-5 minutes');
```

**Get a specific transaction by ID:**

```sql
SELECT id, source_system, event_type, source_id, created_at, shipped_to_core_at FROM triggers WHERE id = 'transaction-id-here';
```

**View database schema:**

```sql
.schema triggers
```

**Manual inspection without opening the shell:**

```bash
sqlite3 .data/core-fallback.db "SELECT COUNT(*) as total_triggers, \
  SUM(CASE WHEN shipped_to_core_at IS NULL THEN 1 ELSE 0 END) as unshipped \
  FROM triggers;"
```

## Troubleshooting

### Webhooks Not Being Logged

If webhooks aren't appearing in the SQLite database:

1. **Verify the app is running:**
   ```bash
   curl http://localhost:3000/health
   ```
   Should return: `{"status":"ok"}`

2. **Check HMAC_VERIFY setting:**
   - If `HMAC_VERIFY=true`, the webhook **must** include a valid signature or it will be rejected with 403.
   - For testing, use `HMAC_VERIFY=false`.

3. **Query the database directly:**
   ```bash
   ./scripts/query-buffer.sh
   # Then: SELECT COUNT(*) FROM triggers WHERE created_at > datetime('now', '-5 minutes');
   ```

4. **Check application logs:**
   ```bash
   npm run dev | grep -i webhook
   ```

### Shipping Backlog Building Up

If `SELECT COUNT(*) FROM triggers WHERE shipped_to_core_at IS NULL` grows continuously:

1. **Verify SHIPPING_URL is configured:**
   ```bash
   echo $SHIPPING_URL
   ```
   Must point to a reachable Core instance (e.g., `http://core:9000/rpc`).

2. **Check if Core is reachable:**
   ```bash
   curl $SHIPPING_URL
   ```
   Should get a response (not "Connection refused").

3. **Verify shipping worker is running:**
   ```bash
   npm run dev | grep -i shipping
   ```
   Should see logs like: `[shipping-worker] Starting shipping worker`

4. **Temporarily increase shipping verbosity:**
   ```bash
   SHIPPING_INTERVAL_MS=10000 npm run dev
   # Shipping will run every 10 seconds instead of 60
   ```

### Port 3000 Already in Use

If you get an error like "Address already in use", set a different port:

```bash
PORT=4000 npm run dev
```

Then use that port in your webhook requests:

```bash
curl http://localhost:4000/health
```

### Database Locked

If the SQLite database shows "database is locked", restart the application:

```bash
# Stop the app (Ctrl+C) and start again
npm run dev
```

This typically happens after a hard crash. Restart will recover gracefully.

### Core Unreachable or Shipping Slow

In Approach 2 (SQLite-primary), Core unreachability is **normal and expected**:

- **Expected Behavior:** Bridgekit continues accepting webhooks and buffering to SQLite.
- **No Service Interruption:** Fastify returns `202 Accepted` to webhooks even if Core is unreachable.
- **Automatic Recovery:** The shipping worker checks Core availability on its regular interval. When Core recovers, unshipped logs flush automatically.

**Logs will accumulate in SQLite until Core recovers.** This is intentional and safe. Monitor the backlog:

```bash
# Check unshipped log count
./scripts/query-buffer.sh
# Then: SELECT COUNT(*) FROM triggers WHERE shipped_to_core_at IS NULL;
```

If the backlog grows large (>10,000 logs), consider:
- Increasing storage capacity (logs are stored in `.data/core-fallback.db`)
- Temporarily reducing `RETENTION_DAYS_SHIPPED` to free disk space
- Ensuring Core is healthy and reachable at `SHIPPING_URL`

### Webhook Validation Failures

If a webhook is rejected (doesn't appear in the database):

1. **Check HMAC validation:**
   - If `HMAC_VERIFY=true`, webhook **must** include a valid `x-zip-signature` header.
   - Signature must match: `HMAC-SHA256(payload, <SYSTEM>_WEBHOOK_SECRET)`
   - If signature is wrong, the server returns `400 Bad Request` and doesn't log the trigger.
   - For testing, use `HMAC_VERIFY=false`.

2. **Verify event format:**
   - Webhook must follow the `/webhooks/{system}/{event}` routing pattern.
   - Both `{system}` and `{event}` must be non-empty URL path segments.
   - If routing is invalid, the server returns `404 Not Found`.

3. **Check CloudEvents v1.0 format:**
   - Webhook must include required CloudEvents fields: `specversion`, `type`, `source`, `id`
   - If validation fails, the server returns `400 Bad Request`.

4. **Inspect the logs:**
   ```bash
   npm run dev | grep -i "error\|webhook\|reject"
   ```

5. **Query the database to verify ingestion:**
   ```bash
   ./scripts/query-buffer.sh
   # Then: SELECT * FROM triggers WHERE created_at > datetime('now', '-5 minutes');
   ```

## Development

### Running Tests

Run tests in watch mode:

```bash
npm run test
```

Run tests once (CI mode):

```bash
npm run test:run
```

Run tests with UI:

```bash
npm run test:ui
```

### Type Checking

Verify TypeScript types (no build required):

```bash
npm run type-check
```

### Linting

Check code style:

```bash
npm run lint
```

### Building

Compile TypeScript to JavaScript:

```bash
npm run build
```

Output is in the `dist/` directory.

## Next Steps

- **[GLOSSARY.md](./GLOSSARY.md)** — Learn domain terminology: Trigger, Action, Adapter, Registry, TAR pattern
- **[docs/technical/architecture.md](./docs/technical/architecture.md)** — Deep dive into system design, MCP contract, and resilience patterns
- **[docs/adr/](./docs/adr/)** — Architecture Decision Records explaining design choices
- **[GitHub Issues](https://github.com/niceandjunky/bridgekit/issues)** — Report bugs or request features

## License

[Add license information]
