# Webhook Handler Decomposition: Refactoring Plan

**Status:** Design Complete (Ready for Implementation)  
**Last Updated:** 2026-11-22  
**Related:** ADR-0004, GLOSSARY.md (Implementation Concepts)

---

## Overview

This plan breaks down the refactoring of `src/webhooks/handler.ts` into two phases:
- **Phase 1:** Extract classes; preserve current behavior (synchronous trigger logging)
- **Phase 2:** Implement async adapter dispatch via TriggerProcessor

---

## Phase 1: Class Extraction (Synchronous Trigger Logging)

### Goal
Extract responsibilities from monolithic `WebhookHandler` into five focused classes. HTTP handler returns 202 immediately after logging Trigger to SQLite. No behavioral changes; all existing tests pass.

### New Files to Create

```
src/webhooks/
├── handler.ts                      (refactored: core logic only)
├── request-orchestrator.ts         (NEW: Fastify HTTP adapter)
├── tar-logger.ts                   (NEW: SQL logging mechanics)
├── deduplication-engine.ts         (NEW: dedup cache logic)
├── payload-validator.ts            (NEW: validation logic)
├── health-check.ts                 (NEW: health reporting)
└── __tests__/
    ├── handler.test.ts             (refactored: test business logic without Fastify)
    ├── request-orchestrator.test.ts (NEW)
    ├── tar-logger.test.ts          (NEW)
    ├── deduplication-engine.test.ts (NEW)
    ├── payload-validator.test.ts   (NEW)
    └── health-check.test.ts        (NEW)
```

### File-by-File Breakdown

#### **1. `payload-validator.ts`** (Pure Validation)

```typescript
import { z } from 'zod';

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export const CloudEventSchema = z.object({
  specversion: z.literal('1.0'),
  type: z.string(),
  source: z.string(),
  id: z.string().uuid(),
  time: z.string().datetime(),
  datacontenttype: z.string().optional(),
  data: z.record(z.unknown()).optional(),
});

export const EventTypeSchema = z.string().regex(/^[a-z0-9]+-[a-z0-9-]+$/);

export class PayloadValidator {
  validate(payload: unknown): z.infer<typeof CloudEventSchema> {
    const result = CloudEventSchema.safeParse(payload);
    if (!result.success) {
      throw new ValidationError(`Invalid CloudEvents payload: ${result.error.message}`);
    }
    return result.data;
  }

  validateEventType(eventType: string): string {
    const result = EventTypeSchema.safeParse(eventType);
    if (!result.success) {
      throw new ValidationError(`Invalid event type: ${eventType}`);
    }
    return result.data;
  }
}
```

**Tests:**
- Valid CloudEvent passes
- Missing required fields fails
- Invalid UUID fails
- Invalid event type (not kebab-case) fails
- Valid event type passes

---

#### **2. `deduplication-engine.ts`** (Dedup Cache)

```typescript
import Database from 'better-sqlite3';

export class DeduplicationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DeduplicationError';
  }
}

export interface DedupResult {
  isDuplicate: boolean;
  sourceSystem: string;
  sourceId: string;
}

export class DeduplicationEngine {
  private ttlMs = 3600000; // 1 hour

  checkDup(
    db: Database.Database,
    sourceSystem: string,
    sourceId: string
  ): DedupResult {
    const stmt = db.prepare(`
      SELECT seen_at FROM dedup_cache
      WHERE source_system = ? AND source_id = ?
    `);
    const row = stmt.get(sourceSystem, sourceId) as { seen_at: string } | undefined;

    if (!row) {
      return { isDuplicate: false, sourceSystem, sourceId };
    }

    const seenAt = new Date(row.seen_at).getTime();
    const now = Date.now();
    const isExpired = (now - seenAt) > this.ttlMs;

    return {
      isDuplicate: !isExpired,
      sourceSystem,
      sourceId,
    };
  }

  addToCache(
    db: Database.Database,
    sourceSystem: string,
    sourceId: string
  ): void {
    const stmt = db.prepare(`
      INSERT OR REPLACE INTO dedup_cache (source_system, source_id, seen_at)
      VALUES (?, ?, datetime('now'))
    `);
    stmt.run(sourceSystem, sourceId);
  }
}
```

**Tests:**
- First check returns `isDuplicate: false`
- Second check (same system, ID) returns `isDuplicate: true`
- Expired cache entry (after 1 hour) returns `isDuplicate: false`
- Different source IDs don't collide

---

#### **3. `tar-logger.ts`** (SQL Logging)

```typescript
import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';

export class TriggerLogError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TriggerLogError';
  }
}

export class TARLogger {
  logTrigger(
    db: Database.Database,
    transactionId: string,
    sourceSystem: string,
    eventType: string,
    sourceId: string,
    rawPayload: unknown
  ): void {
    try {
      const stmt = db.prepare(`
        INSERT INTO triggers (
          id, source_system, event_type, source_id, raw_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const idempotencyKey = `${transactionId}#trigger`;
      stmt.run(
        transactionId,
        sourceSystem,
        eventType,
        sourceId,
        JSON.stringify(rawPayload),
        'pending',
        idempotencyKey
      );
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log trigger: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  logAction(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
    targetSystem: string,
    transformedPayload: unknown
  ): string {
    try {
      const actionId = randomUUID();
      const stmt = db.prepare(`
        INSERT INTO actions (
          id, transaction_id, action_index, target_system, transformed_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const idempotencyKey = `${transactionId}#${actionIndex}#action`;
      stmt.run(
        actionId,
        transactionId,
        actionIndex,
        targetSystem,
        JSON.stringify(transformedPayload),
        'pending',
        idempotencyKey
      );
      return actionId;
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log action: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  logResult(
    db: Database.Database,
    transactionId: string,
    actionIndex: number,
    httpStatus: number,
    responsePayload: unknown,
    status: 'SUCCESS' | 'FAILED' | 'RETRY_PENDING'
  ): void {
    try {
      const stmt = db.prepare(`
        INSERT INTO results (
          id, transaction_id, action_index, http_status, response_payload, status, idempotency_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const idempotencyKey = `${transactionId}#${actionIndex}#result`;
      stmt.run(
        randomUUID(),
        transactionId,
        actionIndex,
        httpStatus,
        JSON.stringify(responsePayload),
        status,
        idempotencyKey
      );
    } catch (error) {
      throw new TriggerLogError(
        `Failed to log result: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  updateTriggerStatus(
    db: Database.Database,
    transactionId: string,
    status: 'pending' | 'processing' | 'processed'
  ): void {
    try {
      const stmt = db.prepare(`
        UPDATE triggers SET status = ? WHERE id = ?
      `);
      stmt.run(status, transactionId);
    } catch (error) {
      throw new TriggerLogError(
        `Failed to update trigger status: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}
```

**Tests:**
- Successful Trigger insert
- Successful Action insert
- Successful Result insert
- Database error throws TriggerLogError
- Idempotency keys are unique per transaction+phase

---

#### **4. `handler.ts`** (Refactored: Business Logic Only)

```typescript
import { randomUUID } from 'crypto';
import { DatabaseConnection } from '../db/database.js';
import { validateHMACSignature } from './hmac.js';
import { PayloadValidator, ValidationError } from './payload-validator.js';
import { DeduplicationEngine, DedupResult } from './deduplication-engine.js';
import { TARLogger, TriggerLogError } from './tar-logger.js';

export interface WebhookHandlerConfig {
  webhookSecrets: Record<string, string>;
  hmacVerify?: boolean;
}

export interface WebhookResult {
  transactionId: string;
  statusCode: number;
}

export class WebhookHandler {
  constructor(
    private db: DatabaseConnection,
    private config: WebhookHandlerConfig,
    private validator: PayloadValidator,
    private deduplicationEngine: DeduplicationEngine,
    private tarLogger: TARLogger
  ) {}

  async handleWebhook(
    system: string,
    event: string,
    payload: unknown,
    rawBody?: string
  ): Promise<WebhookResult> {
    // 1. Validate payload
    const validatedPayload = this.validator.validate(payload);
    this.validator.validateEventType(event);

    // 2. HMAC verification (if enabled)
    const hmacVerifyEnabled = this.config.hmacVerify !== false;
    if (hmacVerifyEnabled) {
      const secret = this.config.webhookSecrets[system];
      if (!secret) {
        throw new ValidationError('Webhook secret not configured for system');
      }
      // Note: rawBody should be passed by RequestOrchestrator
      if (!rawBody || !validateHMACSignature(rawBody, payload, secret)) {
        throw new ValidationError('Invalid signature');
      }
    }

    // 3. Extract dedup key and check
    const sourceId = validatedPayload.id;
    const dedupResult = this.deduplicationEngine.checkDup(this.db, system, sourceId);

    if (dedupResult.isDuplicate) {
      return { transactionId: 'duplicate', statusCode: 202 };
    }

    // 4. Generate transaction ID and log trigger
    const transactionId = randomUUID();
    this.tarLogger.logTrigger(this.db, transactionId, system, event, sourceId, validatedPayload);

    // 5. Add to dedup cache
    this.deduplicationEngine.addToCache(this.db, system, sourceId);

    return { transactionId, statusCode: 202 };
  }
}
```

**Tests:**
- Valid webhook returns `{ statusCode: 202, transactionId }`
- Duplicate webhook returns `{ statusCode: 202, transactionId: 'duplicate' }`
- Invalid payload throws ValidationError
- Invalid signature throws ValidationError
- Missing secret throws ValidationError
- Database error throws TriggerLogError

---

#### **5. `request-orchestrator.ts`** (Fastify Adapter)

```typescript
import { FastifyRequest, FastifyReply } from 'fastify';
import { WebhookHandler, WebhookResult, WebhookHandlerConfig } from './handler.js';
import { ValidationError } from './payload-validator.js';
import { TriggerLogError } from './tar-logger.js';

export class RequestOrchestrator {
  constructor(private handler: WebhookHandler) {}

  async handleWebhookRequest(req: FastifyRequest, reply: FastifyReply): Promise<void> {
    try {
      const { system, event } = req.params as Record<string, string>;
      const rawBody = JSON.stringify(req.body);

      const result = await this.handler.handleWebhook(
        system,
        event,
        req.body,
        rawBody
      );

      if (result.transactionId === 'duplicate') {
        reply.status(202).send({ accepted: true, isDuplicate: true });
        return;
      }

      reply.status(result.statusCode).send({
        accepted: true,
        transactionId: result.transactionId,
      });
    } catch (error) {
      if (error instanceof ValidationError) {
        reply.status(400).send({ error: error.message });
        return;
      }

      if (error instanceof TriggerLogError) {
        reply.status(500).send({ error: error.message });
        return;
      }

      reply.status(500).send({ error: 'Internal server error' });
    }
  }
}
```

**Tests:**
- Valid request returns 202
- ValidationError returns 400
- TriggerLogError returns 500
- Unknown error returns 500

---

#### **6. `health-check.ts`** (Health Reporting)

```typescript
import Database from 'better-sqlite3';

export interface HealthStatus {
  status: 'healthy' | 'degraded' | 'unhealthy';
  details: {
    sqlite?: boolean;
    bree?: boolean;
    coreAvailable?: boolean;
  };
  timestamp: string;
}

export class HealthCheck {
  constructor(private db: Database.Database) {}

  check(): HealthStatus {
    const details: HealthStatus['details'] = {};

    // Check SQLite connectivity
    try {
      this.db.prepare('SELECT 1').get();
      details.sqlite = true;
    } catch {
      details.sqlite = false;
    }

    // Determine overall status
    const allHealthy = Object.values(details).every(v => v === true);
    const anyUnhealthy = Object.values(details).some(v => v === false);

    return {
      status: allHealthy ? 'healthy' : anyUnhealthy ? 'unhealthy' : 'degraded',
      details,
      timestamp: new Date().toISOString(),
    };
  }
}
```

**Tests:**
- Returns `healthy` when SQLite is available
- Returns `unhealthy` when SQLite fails
- Always includes timestamp

---

### Integration: Updated `src/main.ts` or Fastify Setup

```typescript
import Fastify from 'fastify';
import { DatabaseConnection } from './db/database.js';
import { WebhookHandler, WebhookHandlerConfig } from './webhooks/handler.js';
import { RequestOrchestrator } from './webhooks/request-orchestrator.js';
import { PayloadValidator } from './webhooks/payload-validator.js';
import { DeduplicationEngine } from './webhooks/deduplication-engine.js';
import { TARLogger } from './webhooks/tar-logger.js';
import { HealthCheck } from './webhooks/health-check.js';

const fastify = Fastify();
const db = new DatabaseConnection(':memory:'); // or file path

// Instantiate dependencies
const validator = new PayloadValidator();
const deduplicationEngine = new DeduplicationEngine();
const tarLogger = new TARLogger();
const webhookHandler = new WebhookHandler(db, config, validator, deduplicationEngine, tarLogger);
const orchestrator = new RequestOrchestrator(webhookHandler);
const healthCheck = new HealthCheck(db.getInstance());

// Register routes
fastify.post('/webhooks/:system/:event', (req, reply) =>
  orchestrator.handleWebhookRequest(req, reply)
);

fastify.get('/health', (req, reply) => {
  reply.send(healthCheck.check());
});

await fastify.listen({ port: 3000 });
```

---

## Phase 2: Async Adapter Dispatch (TriggerProcessor)

### Goal
Implement async trigger-to-adapter handoff via a Bree worker. After Phase 1 is merged and tested, Phase 2 brings Adapters into the picture.

### New Files to Create

```
src/adapters/
├── adapter.ts                      (interface definition)
├── adapter-registry.ts             (NEW: singleton registry)
├── trigger-processor.ts            (NEW: Bree worker orchestrator)
├── template.adapter.ts             (NEW: scaffolding template)
└── [new adapters here]

src/workers/
├── trigger-processor.worker.ts     (NEW: Bree worker entry point)
└── __tests__/
    └── trigger-processor.worker.test.ts (NEW)
```

### Key Responsibilities (Phase 2)

1. **AdapterRegistry** — Self-registration, lookup by pattern
2. **TriggerProcessor** — Poll, dispatch, log Results, update status
3. **Adapter Scaffolding** — Template for new adapters

---

## Verification Checklist

### After Phase 1

- [ ] All existing tests pass with mocked dependencies
- [ ] New class tests cover happy path + error cases
- [ ] WebhookHandler tests run without Fastify instance
- [ ] RequestOrchestrator tests verify HTTP status code mapping
- [ ] Integration test: webhook arrives → 202 returned → Trigger logged
- [ ] No functional change; Triggers still logged to SQLite synchronously

### After Phase 2

- [ ] Bree worker polls and processes Triggers
- [ ] Adapters self-register and are discovered
- [ ] TriggerProcessor transforms Trigger → Action → dispatch → Result logging
- [ ] Trigger status updates: `pending` → `processing` → `processed`
- [ ] Adapter exceptions are caught; Actions logged as FAILED; Trigger continues

---

## Migration Path (No Breaking Changes)

1. Create new classes in Phase 1; keep old `handler.ts` working
2. Merge Phase 1; test thoroughly
3. Refactor Fastify routes to use RequestOrchestrator
4. Merge Phase 1; deploy
5. Implement TriggerProcessor in Phase 2
6. Merge Phase 2; Bree now processes Triggers asynchronously
7. No downtime; existing Triggers in SQLite are picked up by worker

---

## Related Documents

- **ADR-0004:** Webhook Handler Decomposition (rationale and decisions)
- **GLOSSARY.md:** Implementation Concepts section
- **GitHub Issues:** #54 (architecture.md), #53 (webhooks.md), #55 (adapters.md)

---

**Status:** Ready for Implementation  
**Approval:** @niceandjunky, Copilot  
**Reviewed:** 2026-11-22

Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>
