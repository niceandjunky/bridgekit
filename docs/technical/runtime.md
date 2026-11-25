# Bridgekit Runtime Overview

This document provides a high-level walkthrough of what happens after running `npm start`.

## Startup sequence

1. **Run the compiled server**
   - `npm start` executes `node dist/server.js`.
   - It does not compile TypeScript, so `dist/` must already exist, typically after running `npm run build`.

2. **Load and validate configuration**
   - Environment variables are loaded from `.env`.
   - Zod validates the port, HMAC settings and secrets, shipping configuration, worker intervals, retention periods, and database connections.
   - Invalid configuration terminates the process immediately.

3. **Bootstrap the application**
   - The bootstrap process validates the system registry and sync policies.
   - It opens the central SQLite database, creates the `.data` directory when needed, enables WAL and foreign-key support, and applies pending migrations.
   - Configured external systems are checked. An unavailable external connection is reported as a warning rather than stopping startup.

4. **Start background workers**
   - Bree starts isolated Node.js worker threads:
     - **Processing worker**: every 10 seconds by default; processes pending webhook triggers.
     - **Shipping worker**: every 60 seconds by default; sends completed TAR records to Core.
     - **Cleanup worker**: every hour by default; removes records beyond configured retention periods.
   - The shipping worker is omitted when `SHIPPING_DRIVER=none`.

5. **Create the Fastify HTTP server**
   - The server creates the webhook handler components and registers these routes:
     - `GET /health`
     - `POST /webhooks/:system/:event`
     - `PUT /actions/:id/status`
   - It listens on `0.0.0.0:3000` by default.

## Webhook ingestion

A request to `POST /webhooks/:system/:event` follows this pipeline:

1. Validate the CloudEvent payload and event type.
2. Verify the HMAC signature when HMAC verification is enabled.
3. Check SQLite for duplicate events.
4. Create a transaction ID and store a `pending` Trigger.
5. Add the event to the deduplication cache.
6. Return HTTP `202 Accepted` immediately.

Webhook ingestion is designed to respond quickly: target-system delivery happens asynchronously rather than blocking the HTTP request.

## Asynchronous processing

The processing worker later:

1. Claims a pending Trigger.
2. Finds the adapters registered for its source system and event.
3. Runs each adapter's preparation and transformation logic.
4. Writes an Action to SQLite.
5. Delivers the Action to the target system, or simulates a `200 OK` response when `MOCK_OUTBOUND=true`.
6. Stores the Result and any mapping information.
7. Marks the Trigger as `processed`.

The currently implemented HR flows are:

- `hr/new-employee-joins`: create an employee in Learning.
- `hr/employee-updated`: update an employee in Learning.

Once processing is complete, the shipping worker packages the Trigger, its Actions, and their Results into a TAR sequence and sends it to Core. Successfully shipped Actions become `SHIPPED`, and the Trigger receives a shipping timestamp.

## Shutdown

On `SIGINT` or `SIGTERM`, the server:

1. Stops accepting HTTP requests.
2. Stops the Bree workers.
3. Closes SQLite.
4. Exits after cleanup completes.
