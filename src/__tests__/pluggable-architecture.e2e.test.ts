import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Database from 'better-sqlite3';
import { EmployeeMatchingRules } from '../systems/app/entities/employee.matching-rules.js';
import {
  pollHrEmployees,
  reconcileEmployeeRecords,
} from '../systems/app/processes.js';
import type { ServerRuntime } from '../server.js';

const HR_SYSTEM_ID = 'system-hr';
const LEARNING_SYSTEM_ID = 'learning';
const EMPLOYEE_ENTITY_ID = 'entity-employee';

interface BoundaryRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

interface BoundaryResponse {
  status?: number;
  body?: unknown;
}

interface TestServer {
  baseUrl: string;
  requests: BoundaryRequest[];
  close(): Promise<void>;
}

interface Deferred {
  promise: Promise<void>;
  resolve(): void;
}

const runtimeEnvKeys = [
  'APP_DB_CONNECTION',
  'HR_DB_CONNECTION',
  'LEARNING_DB_CONNECTION',
  'HMAC_VERIFY',
  'MOCK_OUTBOUND',
  'SHIPPING_DRIVER',
  'SHIPPING_URL',
  'SHIPPING_SECRET',
  'LEARNING_API_URL',
  'LEARNING_API_TOKEN',
  'PROCESSING_INTERVAL_MS',
  'SHIPPING_INTERVAL_MS',
  'STUCK_THRESHOLD_SECONDS',
  'CLEANUP_INTERVAL_MS',
] as const;

function deferred(): Deferred {
  let resolvePromise = (): void => {};
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const text = Buffer.concat(chunks).toString();
  return text.length === 0 ? null : JSON.parse(text);
}

async function startTestServer(
  handler: (request: BoundaryRequest) => Promise<BoundaryResponse> | BoundaryResponse,
): Promise<TestServer> {
  const requests: BoundaryRequest[] = [];
  const server = createServer(async (incoming, response) => {
    const request: BoundaryRequest = {
      method: incoming.method ?? 'GET',
      path: new URL(incoming.url ?? '/', 'http://localhost').pathname,
      headers: incoming.headers,
      body: await readJsonBody(incoming),
    };
    requests.push(request);

    try {
      const result = await handler(request);
      response.statusCode = result.status ?? 200;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(result.body ?? {}));
    } catch (error) {
      response.statusCode = 500;
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address() as AddressInfo;

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
    },
  };
}

function cloudEvent(
  type: 'hr.new-employee-joins' | 'hr.employee-updated',
  data: Record<string, unknown>,
): Record<string, unknown> {
  return {
    specversion: '1.0',
    type,
    source: 'hr',
    id: randomUUID(),
    data,
  };
}

function runtimeUrl(runtime: ServerRuntime): string {
  const address = runtime.fastify.server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

async function waitFor<T>(
  read: () => T | undefined,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = read();
      if (value !== undefined) {
        return value;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `Timed out waiting for runtime state${lastError ? `: ${String(lastError)}` : ''}`,
  );
}

async function configureIdentityMappings(
  database: Database.Database,
  hrBaseUrl: string,
  learningBaseUrl: string,
  employee: Record<string, unknown>,
): Promise<void> {
  const hrResponse = await fetch(`${hrBaseUrl}/employees`);
  const hrEmployees = await hrResponse.json() as Array<Record<string, unknown>>;
  const hrDatabase = {
    prepare: () => ({
      all: () => hrEmployees,
    }),
  };

  await pollHrEmployees({
    appDatabase: database,
    hrDatabase,
    syncRunId: `hr-${String(employee.id)}`,
  });

  const learningResponse = await fetch(`${learningBaseUrl}/employees`);
  const learningEmployees = await learningResponse.json() as Array<
    Record<string, unknown>
  >;
  database.prepare(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES (?, 'Learning', 'mysql', 1)
    ON CONFLICT(id) DO NOTHING
  `).run(LEARNING_SYSTEM_ID);
  for (const learningEmployee of learningEmployees) {
    database.prepare(`
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identifier, payload, sync_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(),
      LEARNING_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
      learningEmployee.id,
      learningEmployee.email,
      JSON.stringify(learningEmployee),
      'learning-snapshot',
    );
  }

  await reconcileEmployeeRecords({
    appDatabase: database,
    sourceSystemId: HR_SYSTEM_ID,
    targetSystemId: LEARNING_SYSTEM_ID,
    entityId: EMPLOYEE_ENTITY_ID,
    matchingRules: EmployeeMatchingRules,
  });
}

describe('pluggable architecture runtime e2e', () => {
  let tempDirectory: string;
  let databasePath: string;
  let runtime: ServerRuntime | undefined;
  let servers: TestServer[];
  let savedEnv: Partial<Record<(typeof runtimeEnvKeys)[number], string>>;

  beforeEach(async () => {
    savedEnv = Object.fromEntries(
      runtimeEnvKeys.map((key) => [key, process.env[key]]),
    );
    tempDirectory = await mkdtemp(path.join(tmpdir(), 'bridgekit-e2e-'));
    databasePath = path.join(tempDirectory, 'app.db');
    servers = [];
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.close();
      runtime = undefined;
    }
    await Promise.all(servers.map((server) => server.close()));
    await rm(databasePath, { force: true });
    await rm(`${databasePath}-wal`, { force: true });
    await rm(`${databasePath}-shm`, { force: true });
    await rmdir(tempDirectory);
    for (const key of runtimeEnvKeys) {
      const previous = savedEnv[key];
      if (previous === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous;
      }
    }
    vi.resetModules();
  });

  it('ingests, processes, persists mappings, and ships TAR records with Bree', async () => {
    const manager = {
      id: 'manager-7',
      email: 'manager@example.test',
      firstName: 'Morgan',
      lastName: 'Manager',
    };
    const learningStarted = deferred();
    const releaseLearning = deferred();
    let learningCompleted = false;
    let retryLearningAttempts = 0;
    const hr = await startTestServer((request) => {
      if (request.method === 'GET' && request.path === '/employees') {
        return { body: [manager] };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    servers.push(hr);
    const learning = await startTestServer(async (request) => {
      if (request.method === 'GET' && request.path === '/employees') {
        return {
          body: [{
            ...manager,
            id: 'learning-manager-9',
          }],
        };
      }
      if (request.method === 'POST' && request.path === '/employees') {
        if (
          (request.body as { employeeId?: string }).employeeId
          === 'employee-retry-learning'
        ) {
          retryLearningAttempts += 1;
          if (retryLearningAttempts === 1) {
            return {
              status: 503,
              body: { error: 'Temporary Learning outage' },
            };
          }
          return { status: 201, body: { id: 'learning-retry-employee' } };
        }
        if (
          (request.body as { employeeId?: string }).employeeId
          === 'employee-retry-mapping'
        ) {
          return { status: 201, body: { id: 'learning-mapping-employee' } };
        }
        learningStarted.resolve();
        await releaseLearning.promise;
        learningCompleted = true;
        return { status: 201, body: { id: 'learning-employee-42' } };
      }
      if (
        request.method === 'PATCH'
        && request.path === '/employees/learning-employee-42'
      ) {
        return { body: { id: 'learning-employee-42' } };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    servers.push(learning);
    const core = await startTestServer(() => ({
      body: { jsonrpc: '2.0', result: { accepted: true } },
    }));
    servers.push(core);

    Object.assign(process.env, {
      APP_DB_CONNECTION: databasePath,
      HR_DB_CONNECTION: hr.baseUrl,
      LEARNING_DB_CONNECTION: learning.baseUrl,
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'false',
      SHIPPING_DRIVER: 'mcp_rpc',
      SHIPPING_URL: core.baseUrl,
      SHIPPING_SECRET: 'core-test-secret',
      LEARNING_API_URL: learning.baseUrl,
      LEARNING_API_TOKEN: 'learning-test-token',
      PROCESSING_INTERVAL_MS: '1000',
      SHIPPING_INTERVAL_MS: '1000',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_MS: '600000',
    });

    vi.resetModules();
    const { main } = await import('../server.js');
    runtime = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });
    runtime.bootstrapContext.database.pragma('busy_timeout = 5000');
    await configureIdentityMappings(
      runtime.bootstrapContext.database,
      hr.baseUrl,
      learning.baseUrl,
      manager,
    );

    const ingestion = await fetch(
      `${runtimeUrl(runtime)}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          employeeId: 'employee-42',
          email: 'employee42@example.test',
          firstName: 'Avery',
          lastName: 'Stone',
          managerId: manager.id,
        })),
      },
    );
    const ingestionBody = await ingestion.json() as {
      accepted: boolean;
      transactionId: string;
    };

    expect(ingestion.status).toBe(202);
    expect(ingestionBody.accepted).toBe(true);
    await learningStarted.promise;
    expect(learningCompleted).toBe(false);
    releaseLearning.resolve();

    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT status
        FROM triggers
        WHERE id = ?
      `).get(ingestionBody.transactionId) as
        | { status: string }
        | undefined;
      return row?.status === 'processed' ? row : undefined;
    });
    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT shipped_to_core_at
        FROM triggers
        WHERE id = ?
      `).get(ingestionBody.transactionId) as
        | { shipped_to_core_at: string | null }
        | undefined;
      return row?.shipped_to_core_at ? row : undefined;
    });

    const learningRequests = learning.requests.filter(
      (request) => request.method === 'POST' && request.path === '/employees',
    );
    expect(learningRequests).toHaveLength(1);
    expect(learningRequests[0]?.body).toEqual({
      employeeId: 'employee-42',
      email: 'employee42@example.test',
      firstName: 'Avery',
      lastName: 'Stone',
      managerId: 'learning-manager-9',
    });
    expect(learningRequests[0]?.headers['idempotency-key']).toBe(
      `${ingestionBody.transactionId}#0`,
    );

    const methods = core.requests.map(
      (request) => (request.body as { method?: string }).method,
    );
    expect(methods).toEqual([
      'core_log_trigger',
      'core_log_action',
      'core_log_result',
    ]);

    const updateResponse = await fetch(
      `${runtimeUrl(runtime)}/webhooks/hr/employee-updated`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.employee-updated', {
          employeeId: 'employee-42',
          department: 'Platform',
          managerId: manager.id,
        })),
      },
    );
    const updateBody = await updateResponse.json() as {
      accepted: boolean;
      transactionId: string;
    };
    expect(updateResponse.status).toBe(202);
    expect(updateBody.accepted).toBe(true);

    const updateRequest = await waitFor(() => learning.requests.find(
      (request) =>
        request.method === 'PATCH'
        && request.path === '/employees/learning-employee-42',
    ));
    expect(updateRequest.body).toEqual({
      department: 'Platform',
      managerId: 'learning-manager-9',
    });
    expect(updateRequest.headers['idempotency-key']).toBe(
      `${updateBody.transactionId}#0`,
    );
    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT shipped_to_core_at
        FROM triggers
        WHERE id = ?
      `).get(updateBody.transactionId) as
        | { shipped_to_core_at: string | null }
        | undefined;
      return row?.shipped_to_core_at ? row : undefined;
    });
    expect(runtime.bootstrapContext.database.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = 'employee-42'
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(EMPLOYEE_ENTITY_ID, LEARNING_SYSTEM_ID)).toEqual({ count: 1 });
    expect(core.requests.map(
      (request) => (request.body as { method?: string }).method,
    )).toEqual([
      'core_log_trigger',
      'core_log_action',
      'core_log_result',
      'core_log_trigger',
      'core_log_action',
      'core_log_result',
    ]);

    const missingManagerResponse = await fetch(
      `${runtimeUrl(runtime)}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          employeeId: 'employee-without-manager',
          email: 'orphan@example.test',
          firstName: 'Orphan',
          lastName: 'Employee',
          managerId: 'missing-manager',
        })),
      },
    );
    const missingManagerBody = await missingManagerResponse.json() as {
      accepted: boolean;
      transactionId: string;
    };
    expect(missingManagerResponse.status).toBe(202);
    expect(missingManagerBody.accepted).toBe(true);

    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT status, message
        FROM results
        WHERE transaction_id = ?
      `).get(missingManagerBody.transactionId) as
        | { status: string; message: string | null }
        | undefined;
      return row?.status === 'FAILED' ? row : undefined;
    });
    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT shipped_to_core_at
        FROM triggers
        WHERE id = ?
      `).get(missingManagerBody.transactionId) as
        | { shipped_to_core_at: string | null }
        | undefined;
      return row?.shipped_to_core_at ? row : undefined;
    });
    expect(learning.requests.filter(
      (request) =>
        request.method === 'POST'
        && (request.body as { employeeId?: string }).employeeId === 'employee-without-manager',
    )).toHaveLength(0);
    const missingManagerResult = runtime.bootstrapContext.database.prepare(`
      SELECT http_status, status, message
      FROM results
      WHERE transaction_id = ?
    `).get(missingManagerBody.transactionId);
    expect(missingManagerResult).toMatchObject({
      http_status: null,
      status: 'FAILED',
      message: expect.stringContaining('APP_CLIENT'),
    });

    const retryLearningResponse = await fetch(
      `${runtimeUrl(runtime)}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          employeeId: 'employee-retry-learning',
          email: 'retry@example.test',
          firstName: 'Retry',
          lastName: 'Learning',
          managerId: manager.id,
        })),
      },
    );
    const retryLearningBody = await retryLearningResponse.json() as {
      accepted: boolean;
      transactionId: string;
    };
    expect(retryLearningResponse.status).toBe(202);
    expect(retryLearningBody.accepted).toBe(true);

    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT shipped_to_core_at
        FROM triggers
        WHERE id = ?
      `).get(retryLearningBody.transactionId) as
        | { shipped_to_core_at: string | null }
        | undefined;
      return row?.shipped_to_core_at ? row : undefined;
    });
    const retryLearningRequests = learning.requests.filter(
      (request) =>
        request.method === 'POST'
        && (request.body as { employeeId?: string }).employeeId
          === 'employee-retry-learning',
    );
    expect(retryLearningRequests).toHaveLength(2);
    expect(retryLearningRequests.map(
      (request) => request.headers['idempotency-key'],
    )).toEqual([
      `${retryLearningBody.transactionId}#0`,
      `${retryLearningBody.transactionId}#0`,
    ]);

    runtime.bootstrapContext.database.exec(`
      ALTER TABLE mappings RENAME TO mappings_available;
      CREATE VIEW mappings AS
      SELECT * FROM mappings_available;
    `);
    const mappingRetryResponse = await fetch(
      `${runtimeUrl(runtime)}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          employeeId: 'employee-retry-mapping',
          email: 'mapping-retry@example.test',
          firstName: 'Retry',
          lastName: 'Mapping',
          managerId: manager.id,
        })),
      },
    );
    const mappingRetryBody = await mappingRetryResponse.json() as {
      accepted: boolean;
      transactionId: string;
    };
    expect(mappingRetryResponse.status).toBe(202);

    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT status, message
        FROM results
        WHERE transaction_id = ?
      `).get(mappingRetryBody.transactionId) as
        | { status: string; message: string | null }
        | undefined;
      return row?.status === 'RETRY_PENDING' ? row : undefined;
    });
    runtime.bootstrapContext.database.exec(`
      DROP VIEW mappings;
      ALTER TABLE mappings_available RENAME TO mappings;
    `);

    await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT shipped_to_core_at
        FROM triggers
        WHERE id = ?
      `).get(mappingRetryBody.transactionId) as
        | { shipped_to_core_at: string | null }
        | undefined;
      return row?.shipped_to_core_at ? row : undefined;
    });
    expect(learning.requests.filter(
      (request) =>
        request.method === 'POST'
        && (request.body as { employeeId?: string }).employeeId
          === 'employee-retry-mapping',
    )).toHaveLength(1);
    expect(runtime.bootstrapContext.database.prepare(`
      SELECT external_id
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = 'employee-retry-mapping'
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(EMPLOYEE_ENTITY_ID, LEARNING_SYSTEM_ID)).toEqual({
      external_id: 'learning-mapping-employee',
    });
    const completedTransactions = [
      ingestionBody.transactionId,
      updateBody.transactionId,
      missingManagerBody.transactionId,
      retryLearningBody.transactionId,
      mappingRetryBody.transactionId,
    ];
    for (const transactionId of completedTransactions) {
      expect(core.requests
        .filter((request) =>
          (request.body as { params?: { transaction_id?: string } }).params
            ?.transaction_id === transactionId
        )
        .map((request) => (request.body as { method?: string }).method)
      ).toEqual([
        'core_log_trigger',
        'core_log_action',
        'core_log_result',
      ]);
    }
  }, 30_000);

  it('processes destination delivery when Core shipping is disabled', async () => {
    const manager = {
      id: 'manager-no-shipping',
      email: 'manager-no-shipping@example.test',
      firstName: 'No',
      lastName: 'Shipping',
    };
    const hr = await startTestServer((request) => {
      if (request.method === 'GET' && request.path === '/employees') {
        return { body: [manager] };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    servers.push(hr);
    const learning = await startTestServer((request) => {
      if (request.method === 'GET' && request.path === '/employees') {
        return {
          body: [{
            ...manager,
            id: 'learning-manager-no-shipping',
          }],
        };
      }
      if (request.method === 'POST' && request.path === '/employees') {
        return { status: 201, body: { id: 'learning-employee-no-shipping' } };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    servers.push(learning);

    Object.assign(process.env, {
      APP_DB_CONNECTION: databasePath,
      HR_DB_CONNECTION: hr.baseUrl,
      LEARNING_DB_CONNECTION: learning.baseUrl,
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'false',
      SHIPPING_DRIVER: 'none',
      LEARNING_API_URL: learning.baseUrl,
      LEARNING_API_TOKEN: 'learning-test-token',
      PROCESSING_INTERVAL_MS: '1000',
      SHIPPING_INTERVAL_MS: '1000',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_MS: '600000',
    });
    delete process.env.SHIPPING_URL;
    delete process.env.SHIPPING_SECRET;

    vi.resetModules();
    const { main } = await import('../server.js');
    runtime = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });
    runtime.bootstrapContext.database.pragma('busy_timeout = 5000');
    expect(runtime.bootstrapContext.workers.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['processing-worker', 'cleanup-worker']),
    );
    expect(runtime.bootstrapContext.workers.map(({ name }) => name)).not.toContain(
      'shipping-worker',
    );
    await configureIdentityMappings(
      runtime.bootstrapContext.database,
      hr.baseUrl,
      learning.baseUrl,
      manager,
    );

    const response = await fetch(
      `${runtimeUrl(runtime)}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          employeeId: 'employee-no-shipping',
          email: 'no-shipping@example.test',
          firstName: 'No',
          lastName: 'Shipping',
          managerId: manager.id,
        })),
      },
    );
    const body = await response.json() as {
      accepted: boolean;
      transactionId: string;
    };
    expect(response.status).toBe(202);
    expect(body.accepted).toBe(true);

    await waitFor(() => learning.requests.find(
      (request) =>
        request.method === 'POST'
        && (request.body as { employeeId?: string }).employeeId
          === 'employee-no-shipping',
    ));
    const localState = await waitFor(() => {
      const row = runtime?.bootstrapContext.database.prepare(`
        SELECT trigger_log.status AS trigger_status,
               result_log.status AS result_status,
               trigger_log.shipped_to_core_at
        FROM triggers AS trigger_log
        INNER JOIN results AS result_log
          ON result_log.transaction_id = trigger_log.id
        WHERE trigger_log.id = ?
      `).get(body.transactionId) as
        | {
          trigger_status: string;
          result_status: string;
          shipped_to_core_at: string | null;
        }
        | undefined;
      return row?.trigger_status === 'processed' ? row : undefined;
    });
    expect(localState).toEqual({
      trigger_status: 'processed',
      result_status: 'SUCCESS',
      shipped_to_core_at: null,
    });
  }, 15_000);
});
