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

For comprehensive architecture details, see [docs/architecture.md](./docs/architecture.md).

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
| `ZELLIS_WEBHOOK_SECRET` | `string` | — | HMAC secret for signature validation (required if `HMAC_VERIFY=true`) | Conditional |
| `CORE_MCP_URL` | `string` | — | Core MCP server URL for audit logging | No |
| `PORT` | `number` | `3000` | Fastify server port | No |
| `NODE_ENV` | `string` | `development` | Runtime environment (`development`, `production`, `test`) | No |

**Example `.env` for local development:**

```
HMAC_VERIFY=false
ZELLIS_WEBHOOK_SECRET=test-webhook-secret-12345
CORE_MCP_URL=
PORT=3000
NODE_ENV=development
```

## Sending Test Webhooks

Bridgekit accepts CloudEvents v1.0 webhooks. Test webhooks using the provided helper script:

### Unsigned Webhooks (Development Mode)

For local testing without HMAC signatures (requires `HMAC_VERIFY=false`):

```bash
./docs/examples/sample-webhooks.sh unsigned
```

This will send a sample webhook to the `/webhooks/hr-new-employee-joins` endpoint.

**Manual curl command:**

```bash
curl -X POST http://localhost:3000/webhooks/hr-new-employee-joins \
  -H "Content-Type: application/json" \
  -d @docs/examples/sample-payload.json
```

### Signed Webhooks (Production-Like Mode)

For testing with HMAC-SHA256 signatures (requires `HMAC_VERIFY=true`):

```bash
./docs/examples/sample-webhooks.sh signed
```

**Manual curl command:**

```bash
PAYLOAD=$(cat docs/examples/sample-payload.json)
SECRET="test-webhook-secret-12345"
SIGNATURE=$(echo -n "$PAYLOAD" | openssl dgst -sha256 -hex -mac HMAC -macopt key:"$SECRET" | cut -d' ' -f2)

curl -X POST http://localhost:3000/webhooks/hr-new-employee-joins \
  -H "Content-Type: application/json" \
  -H "X-Zip-Signature: $SIGNATURE" \
  -d "$PAYLOAD"
```

For detailed webhook testing instructions, see [docs/examples/sample-webhooks.sh](./docs/examples/sample-webhooks.sh).

## Querying the SQLite Buffer

Bridgekit maintains a local SQLite buffer (`.data/core-fallback.db`) for offline resilience. Query it using the helper script:

```bash
./scripts/query-buffer.sh
```

This opens an interactive SQLite shell with helpful query examples. The buffer contains:
- **triggers**: Raw incoming webhooks and their transformations
- **dedup_cache**: Duplicate-detection cache for idempotent replay

### Essential Queries

**List all logged triggers (most recent first):**

```sql
SELECT * FROM triggers ORDER BY created_at DESC LIMIT 10;
```

**Count triggers by status:**

```sql
SELECT status, COUNT(*) FROM triggers GROUP BY status;
```

**Get a specific transaction by ID:**

```sql
SELECT * FROM triggers WHERE id = 'transaction-id-here';
```

**View database schema:**

```sql
.schema triggers
```

The database automatically flushes to Core when it becomes reachable again. For manual inspection without opening the shell:

```bash
sqlite3 .data/core-fallback.db "SELECT COUNT(*) FROM triggers;"
```

## Troubleshooting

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

If the SQLite buffer shows "database is locked", restart the application:

```bash
# Stop the app (Ctrl+C) and start again
npm run dev
```

This typically happens after a hard crash. Restart will recover gracefully.

### Core MCP Unreachable

If `CORE_MCP_URL` is configured but unreachable:

- **Expected Behavior:** Bridgekit continues accepting webhooks and buffers them locally to SQLite.
- **No Service Interruption:** Fastify returns 2xx responses to webhooks even if Core is down.
- **Automatic Recovery:** Every 5 minutes, Bridgekit checks if Core is reachable. When it recovers, the buffer flushes automatically.

Check the application logs to verify buffering:

```bash
# Look for "Core unreachable" or "Buffering to SQLite" messages in logs
npm run dev | grep -i core
```

### Webhook Not Captured

If a webhook doesn't appear in the buffer or logs:

1. **Verify the app is running:**
   ```bash
   curl http://localhost:3000/health
   ```

2. **Check HMAC_VERIFY setting:**
   - If `HMAC_VERIFY=true`, the webhook **must** include a valid signature or it will be rejected with a 403.
   - For testing, use `HMAC_VERIFY=false` to skip signature validation.

3. **Inspect the logs:**
   ```bash
   npm run dev
   # Look for POST request logs
   ```

4. **Query the buffer directly:**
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
- **[docs/architecture.md](./docs/architecture.md)** — Deep dive into system design, MCP contract, and resilience patterns
- **[docs/adr/](./docs/adr/)** — Architecture Decision Records explaining design choices
- **[GitHub Issues](https://github.com/niceandjunky/bridgekit/issues)** — Report bugs or request features

## License

[Add license information]
