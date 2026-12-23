// SPDX-License-Identifier: Apache-2.0
import { createHrEmployeePollingDriverFixture } from '../../apps/example/test/fixtures/hr-employee-polling-driver.js';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase,
  type DatabaseConnection,
} from '../../packages/engine/src/persistence/database.js';
import {
  createEngine,
  FastifyBreeRuntimeHost,
  type DatabaseAdapterSession,
  type Engine,
} from '@niceandjunky/bridgekit-engine';
import {
  defineEngineConfiguration,
  type ContractRegistry,
} from '@niceandjunky/bridgekit-engine';
import { SyncScheduleService } from '../../packages/engine/src/sync/schedule.js';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  SyncBootstrapOperatorService,
} from '../../packages/engine/src/sync/bootstrap-operator.js';
import { runCleanupWorker } from '../../packages/engine/src/workers/cleanup-worker.js';
import { SyncScheduleWorker } from '../../packages/engine/src/workers/sync-schedule-worker.js';
import {
  activateEmployeeBootstrap,
  createEmployeeBootstrapActivationContribution,
  runEmployeeBootstrap,
} from '../../apps/example/src/systems/app/sync/employee-bootstrap.js';
import { getPersonEmployeeRegistry } from '../../apps/example/src/systems/contracts/person-employee.registry.js';
import { personEmployeeEntityPersistence } from '../../apps/example/src/systems/app/entity-persistence.js';
import {
  runHrEmployeeSync,
} from '../../apps/example/src/systems/learning/processes/hr-employee-sync.js';
import type { ServerRuntime } from '../server.js';
import {
  bridgekitSystemContribution,
} from '../../apps/example/src/systems/contribution.js';

const HR_SYSTEM_ID = 'system-hr';
const LEARNING_SYSTEM_ID = 'system-learning';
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
  'APP_CONNECTION_TYPE',
  'APP_CONNECTION_STRING',
  'LEARNING_CONNECTION_TYPE',
  'LEARNING_CONNECTION_STRING',
  'HMAC_VERIFY',
  'MOCK_OUTBOUND',
  'LEARNING_API_URL',
  'LEARNING_API_TOKEN',
  'PROCESSING_INTERVAL_SECONDS',
  'STUCK_THRESHOLD_SECONDS',
  'CLEANUP_INTERVAL_SECONDS',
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
  type: string,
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
  database: DatabaseConnection,
  hrBaseUrl: string,
  learningBaseUrl: string,
  employee: Record<string, unknown>,
  contractRegistry: ContractRegistry,
): Promise<void> {
  const hrResponse = await fetch(`${hrBaseUrl}/employees`);
  const hrEmployees = await hrResponse.json() as Array<Record<string, unknown>>;
  const learningResponse = await fetch(`${learningBaseUrl}/employees`);
  const learningEmployees = await learningResponse.json() as Array<
    Record<string, unknown>
  >;
  const authorized = await authorizeWaitingBootstrap(database);
  const report = await runEmployeeBootstrap({
    appDatabase: database,
    ...authorized,
    hrPollingDriver: createHrEmployeePollingDriverFixture({
      listEmployees: () => hrEmployees,
    }),
    learningEmployeeSource: {
      listEmployees: () => learningEmployees,
    },
    contractRegistry,
  });
  await activateEmployeeBootstrap(database, {
    bootstrapRunId: report.bootstrapRunId,
    expectedSourcePollingRunId: report.sourcePollingRunId,
    expectedTargetPollingRunId: report.targetPollingRunId,
    maximumSnapshotAgeMs: 60_000,
    reviewer: 'e2e-operator',
    reason: `Activate ${String(employee.id)} for runtime testing.`,
  });
}

async function authorizeWaitingBootstrap(
  database: DatabaseConnection,
): Promise<{
  bootstrapRunId: string;
  syncRunId: string;
}> {
  const waiting = database.sync.inspectBootstrap({
    processName: 'hr-employees-learning',
  });
  const outcome = await new SyncBootstrapOperatorService(
    createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
  ).execute({
    kind: 'START',
    processName: waiting.processName,
    bootstrapRunId: waiting.bootstrapRunId,
    expectedRevision: waiting.revision,
  });
  if (!outcome.ok) throw outcome.error;
  return {
    bootstrapRunId: waiting.bootstrapRunId,
    syncRunId: waiting.syncRunId,
  };
}

describe('pluggable architecture runtime e2e', () => {
  let tempDirectory: string;
  let databasePath: string;
  let runtime: ServerRuntime | undefined;
  let runtimeDatabaseHandle: DatabaseConnection | undefined;
  let engine: Engine | undefined;
  let servers: TestServer[];
  let savedEnv: Partial<Record<(typeof runtimeEnvKeys)[number], string>>;

  beforeEach(async () => {
    savedEnv = Object.fromEntries(
      runtimeEnvKeys.map((key) => [key, process.env[key]]),
    );
    tempDirectory = await mkdtemp(path.join(tmpdir(), 'bridgekit-e2e-'));
    databasePath = path.join(tempDirectory, 'app.db');
    runtimeDatabaseHandle = undefined;
    servers = [];
  });

  afterEach(async () => {
    if (runtime) {
      await runtime.close();
      runtime = undefined;
    }
    runtimeDatabaseHandle?.close();
    runtimeDatabaseHandle = undefined;
    if (engine) {
      await engine.stop();
      engine = undefined;
    }
    await Promise.all(servers.map((server) => server.close()));
    await rm(databasePath, { force: true });
    await rm(`${databasePath}-wal`, { force: true });
    await rm(`${databasePath}-shm`, { force: true });
    await rm(path.join(tempDirectory, 'learning.db'), { force: true });
    await rm(path.join(tempDirectory, 'learning.db-wal'), { force: true });
    await rm(path.join(tempDirectory, 'learning.db-shm'), { force: true });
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

  function runtimeDatabase(): DatabaseConnection {
    runtimeDatabaseHandle ??= initializeDatabase(
      databasePath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
      (context) => ({
        ...bridgekitSystemContribution.syncPersistenceContributions!(
          context,
        ),
        bootstrapActivation:
          createEmployeeBootstrapActivationContribution(context),
      }),
    );
    return runtimeDatabaseHandle;
  }

  it('health-checks and closes an external Database Session with the Engine', async () => {
    const health = vi.fn(async () => ({
      dialect: 'postgres' as const,
      healthy: true as const,
    }));
    const close = vi.fn(async () => {});
    const session: DatabaseAdapterSession = {
      dialect: 'postgres',
      execute: vi.fn(async () => ({ rows: [], affectedRows: 0 })),
      transaction: vi.fn(async (operation) => operation(session)),
      health,
      close,
    };
    const sessionFactory = vi.fn(async () => session);
    const contributionModule = new URL(
      './fixtures/external-database-contribution.ts',
      import.meta.url,
    ).href;
    const configuration = defineEngineConfiguration({
      policy: {
        role: 'http',
        processingIntervalSeconds: 60,
        triggerProcessingMaxAttempts: 3,
        actionDeliveryMaxAttempts: 3,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 600,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: false,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: databasePath,
      },
      systemConnections: {
        'database-destination': {
          type: 'postgres',
          connectionString:
            'postgres://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      integration: {
        contributionModule,
      },
    });
    engine = createEngine(configuration, new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    }), {
      hmacVerify: false,
      databaseSessionFactory: sessionFactory,
    });

    await engine.start();

    expect(sessionFactory).toHaveBeenCalledOnce();
    expect(sessionFactory).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'postgres' }),
    );
    expect(health).toHaveBeenCalledOnce();

    await engine.stop();
    expect(close).toHaveBeenCalledOnce();
    engine = undefined;
  });

  it('keeps an unavailable external database non-fatal at Engine startup', async () => {
    const contributionModule = new URL(
      './fixtures/external-database-contribution.ts',
      import.meta.url,
    ).href;
    const configuration = defineEngineConfiguration({
      policy: {
        role: 'http',
        processingIntervalSeconds: 60,
        triggerProcessingMaxAttempts: 3,
        actionDeliveryMaxAttempts: 3,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 600,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: false,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: databasePath,
      },
      systemConnections: {
        'database-destination': {
          type: 'postgres',
          connectionString:
            'postgres://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      integration: {
        contributionModule,
      },
    });
    engine = createEngine(configuration, new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    }), {
      hmacVerify: false,
      databaseSessionFactory: async () => {
        throw new Error('external database unavailable');
      },
    });

    await expect(engine.start()).resolves.toBeUndefined();
  });

  it('does not open external databases during Mock Outbound startup', async () => {
    const contributionModule = new URL(
      './fixtures/external-database-contribution.ts',
      import.meta.url,
    ).href;
    const sessionFactory = vi.fn(async (): Promise<DatabaseAdapterSession> => {
      throw new Error('Mock Outbound Mode opened an external database');
    });
    const configuration = defineEngineConfiguration({
      policy: {
        role: 'http',
        processingIntervalSeconds: 60,
        triggerProcessingMaxAttempts: 3,
        actionDeliveryMaxAttempts: 3,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 600,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: true,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: databasePath,
      },
      systemConnections: {
        'database-destination': {
          type: 'postgres',
          connectionString:
            'postgres://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      integration: {
        contributionModule,
      },
    });
    engine = createEngine(configuration, new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    }), {
      hmacVerify: false,
      databaseSessionFactory: sessionFactory,
    });

    await expect(engine.start()).resolves.toBeUndefined();
    expect(sessionFactory).not.toHaveBeenCalled();
  });

  it('closes external pools when bootstrap fails after connection initialization', async () => {
    const close = vi.fn(async () => {});
    const session: DatabaseAdapterSession = {
      dialect: 'postgres',
      execute: vi.fn(async () => ({ rows: [], affectedRows: 0 })),
      transaction: vi.fn(async (operation) => operation(session)),
      health: vi.fn(async () => ({
        dialect: 'postgres' as const,
        healthy: true as const,
      })),
      close,
    };
    const contributionModule = new URL(
      './fixtures/external-database-contribution.ts',
      import.meta.url,
    ).href;
    const configuration = defineEngineConfiguration({
      policy: {
        role: 'http',
        processingIntervalSeconds: 60,
        triggerProcessingMaxAttempts: 3,
        actionDeliveryMaxAttempts: 3,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 600,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: false,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: databasePath,
      },
      systemConnections: {
        'database-destination': {
          type: 'postgres',
          connectionString:
            'postgres://bridgekit:secret@destination.example.test/bridgekit',
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 5,
            acquisitionTimeoutMs: 5000,
            idleTimeoutMs: 30000,
          },
        },
      },
      integration: {
        contributionModule,
      },
    });
    engine = createEngine(configuration, new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port: 0,
    }), {
      hmacVerify: false,
      databaseSessionFactory: async () => session,
      syncSchedules: [{
        processName: 'database-destination-sync',
        sourceSystem: 'database-destination',
        eventType: 'polled',
        bootstrapPolicy: 'none',
        recurrence: {
          type: 'interval',
          milliseconds: 60000,
        },
        timeZone: 'invalid/time-zone',
        enabled: true,
      }],
    });

    await expect(engine.start()).rejects.toThrow(
      'schedule registration',
    );
    expect(close).toHaveBeenCalledOnce();
    engine = undefined;
  });

  const lifecycleManager = {
    id: 701,
    employeeId: 'manager-hr',
    email: 'sync-manager@example.test',
    firstName: 'Sync',
    lastName: 'Manager',
  };
  const lifecycleEmployee = {
    id: 702,
    employeeId: 'employee-hr',
    email: 'sync-employee@example.test',
    firstName: 'Sync',
    lastName: 'Employee',
    managerId: lifecycleManager.id,
  };

  async function startLifecycleServer(
    respondToCreate?: (
      request: BoundaryRequest,
    ) => Promise<BoundaryResponse> | BoundaryResponse,
  ): Promise<TestServer> {
    const learning = await startTestServer((request) => {
      if (request.method === 'GET' && request.path === '/employees') {
        return {
          body: [{
            id: 'learning-manager-701',
            email: lifecycleManager.email,
          }],
        };
      }
      if (request.method === 'POST' && request.path === '/employees') {
        return respondToCreate?.(request) ?? {
          status: 201,
          body: { id: 'learning-employee-702' },
        };
      }
      if (
        (request.method === 'PATCH' || request.method === 'DELETE')
        && request.path.startsWith('/employees/')
      ) {
        return { body: { id: request.path.split('/').at(-1) } };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    servers.push(learning);
    Object.assign(process.env, {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: databasePath,
      LEARNING_CONNECTION_TYPE: 'api',
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'false',
      LEARNING_API_URL: learning.baseUrl,
      LEARNING_API_TOKEN: 'learning-test-token',
      PROCESSING_INTERVAL_SECONDS: '1',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_SECONDS: '600',
    });
    return learning;
  }

  async function startLifecycleRuntime(): Promise<ServerRuntime> {
    vi.resetModules();
    const { main } = await import('../server.js');
    const started = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });
    runtime = started;
    return started;
  }

  async function activateLifecycle(
    _activeRuntime: ServerRuntime,
    learning: TestServer,
  ): Promise<DatabaseConnection> {
    const database = runtimeDatabase();
    const authorized = await authorizeWaitingBootstrap(database);
    const bootstrap = await runEmployeeBootstrap({
      appDatabase: database,
      ...authorized,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [lifecycleManager],
      }),
      learningEmployeeSource: {
        listEmployees: async () => {
          const response = await fetch(`${learning.baseUrl}/employees`);
          return await response.json() as Array<Record<string, unknown>>;
        },
      },
      contractRegistry: getPersonEmployeeRegistry(),
    });
    expect(bootstrap.records.filter(
      (record) => record.outcome !== 'AUTO_MATCH',
    )).toEqual([]);
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: bootstrap.bootstrapRunId,
      expectedSourcePollingRunId: bootstrap.sourcePollingRunId,
      expectedTargetPollingRunId: bootstrap.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'e2e-operator',
      reason: 'Activate full sync lifecycle.',
    });
    return database;
  }

  async function createLifecycleEmployee(
    database: DatabaseConnection,
  ): Promise<void> {
    const creation = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [lifecycleManager, lifecycleEmployee],
      }),
    });
    expect(creation.status).toBe('COMPLETE');
    await waitFor(() => {
      const mapping = database.prepare(`
        SELECT external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state = 'MAPPED'
      `).get(
        EMPLOYEE_ENTITY_ID,
        LEARNING_SYSTEM_ID,
        'learning-employee-702',
      ) as { external_id: string } | undefined;
      return mapping;
    });
  }

  it('ingests, processes, and persists mappings with Bree', async () => {
    const manager = {
      id: 7,
      email: 'manager@example.test',
      firstName: 'Morgan',
      lastName: 'Manager',
    };
    const learningStarted = deferred();
    const releaseLearning = deferred();
    const mappingLearningStarted = deferred();
    const releaseMappingLearning = deferred();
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
          mappingLearningStarted.resolve();
          await releaseMappingLearning.promise;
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
    Object.assign(process.env, {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: databasePath,
      LEARNING_CONNECTION_TYPE: 'api',
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'true',
      LEARNING_API_URL: learning.baseUrl,
      LEARNING_API_TOKEN: 'learning-test-token',
      PROCESSING_INTERVAL_SECONDS: '1',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_SECONDS: '600',
    });

    vi.resetModules();
    const { main } = await import('../server.js');
    runtime = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });
    runtimeDatabase().pragma('busy_timeout = 5000');
    await configureIdentityMappings(
      runtimeDatabase(),
      hr.baseUrl,
      learning.baseUrl,
      manager,
      getPersonEmployeeRegistry(),
    );

    const ingestion = await fetch(
      `${runtime.baseUrl}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          id: 42,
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
      const row = runtimeDatabase().prepare(`
        SELECT status
        FROM triggers
        WHERE id = ?
      `).get(ingestionBody.transactionId) as
        | { status: string }
        | undefined;
      return row?.status === 'processed' ? row : undefined;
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
      `${ingestionBody.transactionId}#0#action`,
    );
    await waitFor(() =>
      runtimeDatabase().prepare(`
        SELECT internal_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = 'learning-employee-42'
          AND state = 'MAPPED'
      `).get(EMPLOYEE_ENTITY_ID, LEARNING_SYSTEM_ID),
    );

    const updateResponse = await fetch(
      `${runtime.baseUrl}/webhooks/hr/employee-updated`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.employee-updated', {
          id: 42,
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
      employeeId: 'employee-42',
      department: 'Platform',
      managerId: 'learning-manager-9',
    });
    expect(updateRequest.headers['idempotency-key']).toBe(
      `${updateBody.transactionId}#0#action`,
    );
    const canonicalEmployee = runtimeDatabase().prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND external_id = '42'
        AND system_id = 'system-hr'
        AND state = 'MAPPED'
    `).get(EMPLOYEE_ENTITY_ID) as { internal_id: string };
    expect(runtimeDatabase().prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = ?
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(
      EMPLOYEE_ENTITY_ID,
      canonicalEmployee.internal_id,
      LEARNING_SYSTEM_ID,
    )).toEqual({ count: 1 });
    const missingManagerResponse = await fetch(
      `${runtime.baseUrl}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          id: 43,
          employeeId: 'employee-without-manager',
          email: 'orphan@example.test',
          firstName: 'Orphan',
          lastName: 'Employee',
          managerId: 8,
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
      const row = runtimeDatabase().prepare(`
        SELECT status, processing_error
        FROM triggers
        WHERE id = ?
      `).get(missingManagerBody.transactionId) as
        | { status: string; processing_error: string | null }
        | undefined;
      return row?.status === 'failed' ? row : undefined;
    });
    expect(learning.requests.filter(
      (request) =>
        request.method === 'POST'
        && (request.body as { employeeId?: string }).employeeId === 'employee-without-manager',
    )).toHaveLength(0);
    const missingManagerResult = runtimeDatabase().prepare(`
      SELECT status, processing_error
      FROM triggers
      WHERE id = ?
    `).get(missingManagerBody.transactionId);
    expect(missingManagerResult).toMatchObject({
      status: 'failed',
      processing_error: expect.stringContaining('APP_CLIENT'),
    });
    expect(runtimeDatabase().prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(missingManagerBody.transactionId)).toEqual({ count: 0 });
    expect(runtimeDatabase().prepare(`
      SELECT COUNT(*) AS count
      FROM results
      WHERE transaction_id = ?
    `).get(missingManagerBody.transactionId)).toEqual({ count: 0 });

    const retryLearningResponse = await fetch(
      `${runtime.baseUrl}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          id: 44,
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
      const row = runtimeDatabase().prepare(`
        SELECT status
        FROM results
        WHERE transaction_id = ?
      `).get(retryLearningBody.transactionId) as
        | { status: string }
        | undefined;
      return row?.status === 'SUCCESS' ? row : undefined;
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
      `${retryLearningBody.transactionId}#0#action`,
      `${retryLearningBody.transactionId}#0#action`,
    ]);

    const mappingRetryResponse = await fetch(
      `${runtime.baseUrl}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          id: 45,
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
    await mappingLearningStarted.promise;
    runtimeDatabase().exec(`
      ALTER TABLE mappings RENAME TO mappings_available;
      CREATE VIEW mappings AS
      SELECT * FROM mappings_available;
    `);
    releaseMappingLearning.resolve();

    await waitFor(() => {
      const row = runtimeDatabase().prepare(`
        SELECT status, message
        FROM results
        WHERE transaction_id = ?
      `).get(mappingRetryBody.transactionId) as
        | { status: string; message: string | null }
        | undefined;
      return row?.status === 'RETRY_PENDING' ? row : undefined;
    });
    runtimeDatabase().exec(`
      DROP VIEW mappings;
      ALTER TABLE mappings_available RENAME TO mappings;
    `);

    await waitFor(() => {
      const row = runtimeDatabase().prepare(`
        SELECT status
        FROM results
        WHERE transaction_id = ?
      `).get(mappingRetryBody.transactionId) as
        | { status: string }
        | undefined;
      return row?.status === 'SUCCESS' ? row : undefined;
    });
    expect(learning.requests.filter(
      (request) =>
        request.method === 'POST'
        && (request.body as { employeeId?: string }).employeeId
          === 'employee-retry-mapping',
    )).toHaveLength(1);
    const retryEmployee = runtimeDatabase().prepare(`
      SELECT internal_id
      FROM mappings
      WHERE entity_id = ?
        AND external_id = '45'
        AND system_id = 'system-hr'
        AND state = 'MAPPED'
    `).get(EMPLOYEE_ENTITY_ID) as { internal_id: string };
    expect(runtimeDatabase().prepare(`
      SELECT external_id
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = ?
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(
      EMPLOYEE_ENTITY_ID,
      retryEmployee.internal_id,
      LEARNING_SYSTEM_ID,
    )).toEqual({
      external_id: 'learning-mapping-employee',
    });
    const completedTransactions = [
      ingestionBody.transactionId,
      updateBody.transactionId,
      retryLearningBody.transactionId,
      mappingRetryBody.transactionId,
    ];
    for (const transactionId of completedTransactions) {
      expect(runtimeDatabase().prepare(`
        SELECT trigger_log.status AS trigger_status,
               action_log.id AS action_id,
               result_log.id AS result_id
        FROM triggers AS trigger_log
        INNER JOIN actions AS action_log
          ON action_log.transaction_id = trigger_log.id
        INNER JOIN results AS result_log
          ON result_log.transaction_id = trigger_log.id
          AND result_log.action_index = action_log.action_index
        WHERE trigger_log.id = ?
      `).get(transactionId)).toMatchObject({
        trigger_status: 'processed',
        action_id: expect.any(String),
        result_id: expect.any(String),
      });
    }
  }, 30_000);

  it('persists destination delivery in the local APP Database', async () => {
    const manager = {
      id: 70,
      email: 'manager-local@example.test',
      firstName: 'Local',
      lastName: 'Manager',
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
            id: 'learning-manager-local',
          }],
        };
      }
      if (request.method === 'POST' && request.path === '/employees') {
        return { status: 201, body: { id: 'learning-employee-local' } };
      }
      return { status: 404, body: { error: 'Not found' } };
    });
    servers.push(learning);

    Object.assign(process.env, {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: databasePath,
      LEARNING_CONNECTION_TYPE: 'api',
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'true',
      LEARNING_API_URL: learning.baseUrl,
      LEARNING_API_TOKEN: 'learning-test-token',
      PROCESSING_INTERVAL_SECONDS: '1',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_SECONDS: '600',
    });

    vi.resetModules();
    const { main } = await import('../server.js');
    const startedRuntime = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });
    runtime = startedRuntime;
    runtimeDatabase().pragma('busy_timeout = 5000');
    await configureIdentityMappings(
      runtimeDatabase(),
      hr.baseUrl,
      learning.baseUrl,
      manager,
      getPersonEmployeeRegistry(),
    );

    const response = await fetch(
      `${startedRuntime.baseUrl}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          id: 46,
          employeeId: 'employee-local',
          email: 'local@example.test',
          firstName: 'Local',
          lastName: 'Employee',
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
          === 'employee-local',
    ));
    const localState = await waitFor(() => {
      const row = runtimeDatabase().prepare(`
        SELECT trigger_log.status AS trigger_status,
               result_log.status AS result_status
        FROM triggers AS trigger_log
        INNER JOIN results AS result_log
          ON result_log.transaction_id = trigger_log.id
        WHERE trigger_log.id = ?
      `).get(body.transactionId) as
        | {
          trigger_status: string;
          result_status: string;
        }
        | undefined;
      return row?.trigger_status === 'processed' ? row : undefined;
    });
    expect(localState).toEqual({
      trigger_status: 'processed',
      result_status: 'SUCCESS',
    });
  }, 15_000);

  it('delivers a host-contributed custom Action with Bree', async () => {
    Object.assign(process.env, {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: databasePath,
      LEARNING_CONNECTION_TYPE: 'api',
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'false',
      LEARNING_API_URL: 'https://learning.example.test/api',
      LEARNING_API_TOKEN: 'learning-test-token',
      PROCESSING_INTERVAL_SECONDS: '1',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_SECONDS: '600',
    });

    const contributionModule = new URL(
      './fixtures/host-process-contribution.ts',
      import.meta.url,
    ).href;

    vi.resetModules();
    const { main } = await import('../server.js');
    const configuration = defineEngineConfiguration({
      policy: {
        role: 'all',
        processingIntervalSeconds: 1,
        triggerProcessingMaxAttempts: 3,
        actionDeliveryMaxAttempts: 3,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 600,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: false,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: databasePath,
      },
      systemConnections: {
        learning: {
          type: 'api',
          apiUrl: 'https://learning.example.test/api',
          apiToken: 'learning-test-token',
        },
      },
      integration: {
        contributionModule,
        systems: [{
          name: 'hr',
          label: 'HR',
          role: 'source',
        }, {
          name: 'learning',
          label: 'Learning',
          role: 'destination',
        }],
      },
    });
    runtime = await main({
      configuration,
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
      syncSchedules: [],
      environment: process.env,
    });

    const response = await fetch(
      `${runtime.baseUrl}/webhooks/hr/member-created`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.member-created', {
          memberId: 'member-42',
        })),
      },
    );
    const body = await response.json() as {
      accepted: boolean;
      transactionId: string;
    };
    expect(response.status).toBe(202);
    expect(body.accepted).toBe(true);

    await waitFor(() => {
      const result = runtimeDatabase().prepare(`
        SELECT status, http_status
        FROM results
        WHERE transaction_id = ?
      `).get(body.transactionId) as
        | { status: string; http_status: number }
        | undefined;
      return result?.status === 'SUCCESS' ? result : undefined;
    }, 15_000);
    expect(runtimeDatabase().prepare(`
      SELECT target_system, operation, status, delivery_external_id
      FROM actions
      WHERE transaction_id = ?
    `).get(body.transactionId)).toEqual({
      target_system: 'learning',
      operation: 'host.provisionMember',
      status: 'SUCCESS',
      delivery_external_id: 'host-member-1',
    });
    expect(runtimeDatabase().prepare(`
      SELECT status, http_status
      FROM results
      WHERE transaction_id = ?
    `).get(body.transactionId)).toEqual({
      status: 'SUCCESS',
      http_status: 201,
    });
  });

  it('runs a synthetic Client Project through the public Engine lifecycle', async () => {
    const destination = await startTestServer((request) => {
      expect(request.method).toBe('POST');
      expect(request.path).toBe('/records');
      expect(request.headers.authorization).toBe('Bearer synthetic-token');
      expect(request.body).toEqual({ recordId: 'record-42' });
      return {
        status: 201,
        body: { id: 'record-42' },
      };
    });
    servers.push(destination);
    const reservation = await startTestServer(() => ({}));
    const port = Number(new URL(reservation.baseUrl).port);
    await reservation.close();
    const contributionModule = new URL(
      './fixtures/synthetic-client-contribution.ts',
      import.meta.url,
    ).href;
    const configuration = defineEngineConfiguration({
      policy: {
        role: 'all',
        processingIntervalSeconds: 1,
        triggerProcessingMaxAttempts: 3,
        actionDeliveryMaxAttempts: 3,
        stuckThresholdSeconds: 300,
        cleanupIntervalSeconds: 600,
        retentionDays: 30,
        syncLogRetentionDays: 7,
        mockOutbound: false,
      },
      appDatabase: {
        type: 'sqlite',
        connectionString: databasePath,
      },
      systemConnections: {
        destination: {
          type: 'api',
          apiUrl: destination.baseUrl,
          apiToken: 'synthetic-token',
        },
      },
      integration: {
        contributionModule,
      },
    });
    engine = createEngine(configuration, new FastifyBreeRuntimeHost({
      host: '127.0.0.1',
      port,
    }), {
      hmacVerify: false,
    });

    await engine.start();
    const response = await fetch(
      `http://127.0.0.1:${port}/webhooks/source/record-created`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('synthetic.record-created', {
          recordId: 'record-42',
        })),
      },
    );
    const body = await response.json() as {
      accepted: boolean;
      transactionId: string;
    };

    expect(response.status).toBe(202);
    expect(body.accepted).toBe(true);
    const observation = new Database(databasePath, {
      readonly: true,
      fileMustExist: true,
    });
    try {
      const action = await waitFor(() => {
        const action = observation.prepare(`
          SELECT status, delivery_attempts
          FROM actions
          WHERE transaction_id = ?
        `).get(body.transactionId) as
          | { status: string; delivery_attempts: number }
          | undefined;
        return action?.status === 'SUCCESS' ? action : undefined;
      });

      expect(observation.prepare(`
        SELECT source_system, event_type, status, processing_attempts
        FROM triggers
        WHERE id = ?
      `).get(body.transactionId)).toEqual({
        source_system: 'source',
        event_type: 'record-created',
        status: 'processed',
        processing_attempts: 1,
      });
      expect(observation.prepare(`
        SELECT target_system, operation, transformed_payload, status,
          delivery_attempts, delivery_http_status, delivery_external_id
        FROM actions
        WHERE transaction_id = ?
      `).get(body.transactionId)).toEqual({
        target_system: 'destination',
        operation: 'synthetic.createRecord',
        transformed_payload: '{"recordId":"record-42"}',
        status: 'SUCCESS',
        delivery_attempts: 1,
        delivery_http_status: 201,
        delivery_external_id: 'record-42',
      });
      expect(observation.prepare(`
        SELECT status, http_status, response_payload
        FROM results
        WHERE transaction_id = ?
      `).get(body.transactionId)).toEqual({
        status: 'SUCCESS',
        http_status: 201,
        response_payload: '{"id":"record-42"}',
      });
      expect(observation.prepare(`
        SELECT attempt_number, phase, status, ambiguous, http_status,
          response_payload
        FROM action_delivery_attempts
        WHERE action_id = (
          SELECT id FROM actions WHERE transaction_id = ?
        )
      `).get(body.transactionId)).toEqual({
        attempt_number: 1,
        phase: 'DELIVERY',
        status: 'SUCCESS',
        ambiguous: 0,
        http_status: 201,
        response_payload: '{"id":"record-42"}',
      });
      expect(action.delivery_attempts).toBe(1);
      expect(destination.requests).toHaveLength(1);
    } finally {
      observation.close();
    }

    await engine.stop();
    engine = undefined;
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  }, 15_000);

  it('routes Learning Actions through its configured SQLite connection', async () => {
    const learningDatabasePath = path.join(tempDirectory, 'learning.db');
    const learningDatabase = new Database(learningDatabasePath);
    learningDatabase.exec(`
      CREATE TABLE employees (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        employeeId TEXT NOT NULL UNIQUE,
        firstName TEXT NOT NULL,
        lastName TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        department TEXT,
        startDate TEXT,
        managerId TEXT
      )
    `);
    learningDatabase.close();

    Object.assign(process.env, {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: databasePath,
      LEARNING_CONNECTION_TYPE: 'sqlite',
      LEARNING_CONNECTION_STRING: learningDatabasePath,
      HMAC_VERIFY: 'false',
      MOCK_OUTBOUND: 'false',
      PROCESSING_INTERVAL_SECONDS: '1',
      STUCK_THRESHOLD_SECONDS: '300',
      CLEANUP_INTERVAL_SECONDS: '600',
    });

    vi.resetModules();
    const { main } = await import('../server.js');
    runtime = await main({
      host: '127.0.0.1',
      port: 0,
      registerSignalHandlers: false,
    });
    runtimeDatabase().pragma('busy_timeout = 5000');
    runtimeDatabase().ensurePollingEntities(
      {
        id: HR_SYSTEM_ID,
        name: 'HR',
        connectionType: 'sqlite',
      },
      {
        id: EMPLOYEE_ENTITY_ID,
        name: 'Employee',
        schema: {
          identifierFields: ['employeeId', 'email'],
          externalIdField: 'id',
        },
      },
    );
    runtimeDatabase().prepare(`
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, 'Learning', 'sqlite', 1)
      ON CONFLICT(id) DO NOTHING
    `).run(LEARNING_SYSTEM_ID);

    const response = await fetch(
      `${runtime.baseUrl}/webhooks/hr/new-employee-joins`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(cloudEvent('hr.new-employee-joins', {
          id: 47,
          employeeId: 'employee-sqlite',
          email: 'sqlite@example.test',
          firstName: 'SQLite',
          lastName: 'Employee',
        })),
      },
    );
    const body = await response.json() as {
      accepted: boolean;
      transactionId: string;
    };

    expect(response.status).toBe(202);
    expect(body.accepted).toBe(true);
    const result = await waitFor(() => {
      const row = runtimeDatabase().prepare(`
        SELECT status, message
        FROM results
        WHERE transaction_id = ?
      `).get(body.transactionId) as
        | { status: string; message: string | null }
        | undefined;
      return row?.status === 'SUCCESS' || row?.status === 'FAILED'
        ? row
        : undefined;
    });
    expect(result.message).toBeNull();
    expect(result.status).toBe('SUCCESS');

    const resultDatabase = new Database(learningDatabasePath, {
      readonly: true,
    });
    const sqliteResult = resultDatabase.prepare(`
      SELECT employeeId, firstName, lastName, email
      FROM employees
    `).get();
    resultDatabase.close();
    expect(sqliteResult).toEqual({
      employeeId: 'employee-sqlite',
      firstName: 'SQLite',
      lastName: 'Employee',
      email: 'sqlite@example.test',
    });
    expect(runtimeDatabase().prepare(`
      SELECT result_log.status, result_log.http_status
      FROM results AS result_log
      WHERE result_log.transaction_id = ?
    `).get(body.transactionId)).toEqual({
      status: 'SUCCESS',
      http_status: null,
    });
  }, 15_000);

  it.each([
    {
      label: 'employeeId-only',
      hr: {
        id: 801,
        employeeId: 'identity-only',
      },
      learning: {
        id: 'learning-801',
        employeeId: 'identity-only',
      },
      automatic: true,
    },
    {
      label: 'name-only',
      hr: {
        id: 802,
        firstName: 'Alternative',
        lastName: 'Identity',
      },
      learning: {
        id: 'learning-802',
        firstName: 'Alternative',
        lastName: 'Identity',
      },
      automatic: true,
    },
    {
      label: 'shared-empty-values',
      hr: {
        id: 803,
      },
      learning: {
        id: 'learning-803',
      },
      automatic: false,
    },
  ])('applies $label bootstrap matching semantics', async ({
    hr,
    learning,
    automatic,
  }) => {
    const database = initializeDatabase(
      ':memory:',
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
      (context) => ({
        ...bridgekitSystemContribution.syncPersistenceContributions!(
          context,
        ),
        bootstrapActivation:
          createEmployeeBootstrapActivationContribution(context),
      }),
    );
    try {
      const report = await runEmployeeBootstrap({
        appDatabase: database,
        hrPollingDriver: createHrEmployeePollingDriverFixture({ listEmployees: () => [hr] }),
        learningEmployeeSource: { listEmployees: () => [learning] },
        contractRegistry: getPersonEmployeeRegistry(),
      });
      const automaticMatches = report.records.filter(
        ({ outcome }) => outcome === 'AUTO_MATCH',
      );
      expect(automaticMatches.length > 0).toBe(automatic);
    } finally {
      database.close();
    }
  });

  it('recovers and activates an interrupted employee bootstrap', async () => {
    const learning = await startLifecycleServer();
    const initialRuntime = await startLifecycleRuntime();
    let database = runtimeDatabase();
    const authorized = await authorizeWaitingBootstrap(database);
    const bootstrapPollingStarted = deferred();
    const releaseBootstrapPolling = deferred();
    const interruptedBootstrap = runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: async () => {
          bootstrapPollingStarted.resolve();
          await releaseBootstrapPolling.promise;
          return [lifecycleManager];
        },
      }),
      learningEmployeeSource: {
        listEmployees: async () => {
          const response = await fetch(`${learning.baseUrl}/employees`);
          return await response.json() as Array<Record<string, unknown>>;
        },
      },
      ...authorized,
      contractRegistry: getPersonEmployeeRegistry(),
    });
    await bootstrapPollingStarted.promise;
    runtimeDatabaseHandle?.close();
    runtimeDatabaseHandle = undefined;
    await initialRuntime.close();
    runtime = undefined;
    releaseBootstrapPolling.resolve();
    await expect(interruptedBootstrap).rejects.toThrow();
    await startLifecycleRuntime();
    database = runtimeDatabase();
    const bootstrap = await runEmployeeBootstrap({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [lifecycleManager],
      }),
      learningEmployeeSource: {
        listEmployees: async () => {
          const response = await fetch(`${learning.baseUrl}/employees`);
          return await response.json() as Array<Record<string, unknown>>;
        },
      },
      ...authorized,
      contractRegistry: getPersonEmployeeRegistry(),
    });
    expect(bootstrap.records.filter(
      (record) => record.outcome !== 'AUTO_MATCH',
    )).toEqual([]);
    await activateEmployeeBootstrap(database, {
      bootstrapRunId: bootstrap.bootstrapRunId,
      expectedSourcePollingRunId: bootstrap.sourcePollingRunId,
      expectedTargetPollingRunId: bootstrap.targetPollingRunId,
      maximumSnapshotAgeMs: 60_000,
      reviewer: 'e2e-operator',
      reason: 'Activate full sync lifecycle.',
    });
  }, 45_000);

  it('fails closed for an empty activated sync source', async () => {
    const learning = await startLifecycleServer();
    const activeRuntime = await startLifecycleRuntime();
    const database = await activateLifecycle(activeRuntime, learning);
    await expect(runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({ listEmployees: () => [] }),
    })).rejects.toThrow('empty');
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE operation = 'learning.deactivateEmployee'
    `).get()).toEqual({ count: 0 });
  }, 45_000);

  it('retries a stale employee delivery with the same idempotency key', async () => {
    const deliveryStarted = deferred();
    const releaseDelivery = deferred();
    const learning = await startLifecycleServer(() => {
      deliveryStarted.resolve();
      return releaseDelivery.promise.then(() => ({
        status: 201,
        body: { id: 'learning-employee-702' },
      }));
    });
    const initialRuntime = await startLifecycleRuntime();
    let database = await activateLifecycle(initialRuntime, learning);
    const creation = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [lifecycleManager, lifecycleEmployee],
      }),
    });
    await deliveryStarted.promise;
    database.prepare(`
      UPDATE actions
      SET delivery_started_at = datetime('now', '-1 hour'),
          updated_at = datetime('now', '-1 hour')
      WHERE transaction_id = ?
        AND operation = 'learning.createEmployee'
    `).run(creation.transactionId);
    await startLifecycleRuntime();
    await waitFor(() => {
      const requests = learning.requests.filter(
        (request) =>
          request.method === 'POST'
          && request.path === '/employees',
      );
      return requests.length === 2 ? requests : undefined;
    });
    releaseDelivery.resolve();
    await initialRuntime.close();
    database = runtimeDatabase();
    await waitFor(() => {
      const mapping = database.prepare(`
        SELECT external_id
        FROM mappings
        WHERE entity_id = ?
          AND system_id = ?
          AND external_id = ?
          AND state = 'MAPPED'
      `).get(
        EMPLOYEE_ENTITY_ID,
        LEARNING_SYSTEM_ID,
        'learning-employee-702',
      ) as { external_id: string } | undefined;
      return mapping;
    });
    expect(creation.status).toBe('COMPLETE');
    expect(learning.requests.find(
      (request) =>
        request.method === 'POST'
        && request.path === '/employees',
    )?.body).toMatchObject({
      employeeId: 'employee-hr',
      managerId: 'learning-manager-701',
    });
    const createRequests = learning.requests.filter(
      (request) =>
        request.method === 'POST'
        && request.path === '/employees',
    );
    expect(createRequests).toHaveLength(2);
    expect(new Set(createRequests.map(
      (request) => request.headers['idempotency-key'],
    ))).toHaveLength(1);
  }, 45_000);

  it('updates an activated employee mapping', async () => {
    const learning = await startLifecycleServer();
    const activeRuntime = await startLifecycleRuntime();
    const database = await activateLifecycle(activeRuntime, learning);
    await createLifecycleEmployee(database);
    const update = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          lifecycleManager,
          {
            ...lifecycleEmployee,
            employeeId: 'employee-hr-updated',
            department: 'Platform',
          },
        ],
      }),
    });
    expect(update.status).toBe('COMPLETE');
    await waitFor(() => {
      const row = database.prepare(`
        SELECT status
        FROM results
        WHERE transaction_id = ?
          AND action_index = (
            SELECT MIN(action_index)
            FROM actions
            WHERE transaction_id = ?
              AND operation = 'learning.updateEmployee'
          )
      `).get(update.transactionId, update.transactionId) as
        | { status: string }
        | undefined;
      return row?.status === 'SUCCESS' ? row : undefined;
    });
    const updateRequest = learning.requests.find(
      (request) =>
        request.method === 'PATCH'
        && request.path === '/employees/learning-employee-702',
    );
    expect(updateRequest?.body).toMatchObject({
      employeeId: 'employee-hr-updated',
    });
  }, 45_000);

  it('queues conflicting employee changes for manual review', async () => {
    const learning = await startLifecycleServer();
    const activeRuntime = await startLifecycleRuntime();
    const database = await activateLifecycle(activeRuntime, learning);
    await createLifecycleEmployee(database);
    const review = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [
          lifecycleManager,
          lifecycleEmployee,
          {
            ...lifecycleEmployee,
            id: 703,
            employeeId: 'employee-conflict',
          },
        ],
      }),
    });
    expect(review.status).toBe('PARTIAL');
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM sync_logs
      WHERE sync_run_id = ?
        AND reconciliation_state = 'PENDING_MANUAL_REVIEW'
    `).get(review.syncRunId)).toEqual({ count: 1 });
    expect(database.prepare(`
      SELECT external_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'MAPPED'
    `).get(
      EMPLOYEE_ENTITY_ID,
      LEARNING_SYSTEM_ID,
      'learning-employee-702',
    )).toEqual({ external_id: 'learning-employee-702' });
  }, 45_000);

  it('deactivates an employee removed from the activated source', async () => {
    const learning = await startLifecycleServer();
    const activeRuntime = await startLifecycleRuntime();
    const database = await activateLifecycle(activeRuntime, learning);
    await createLifecycleEmployee(database);
    const deactivation = await runHrEmployeeSync({
      appDatabase: database,
      hrPollingDriver: createHrEmployeePollingDriverFixture({
        listEmployees: () => [lifecycleManager],
      }),
    });
    await waitFor(() => {
      const row = database.prepare(`
        SELECT results.status
        FROM actions
        INNER JOIN results
          ON results.transaction_id = actions.transaction_id
         AND results.action_index = actions.action_index
        WHERE actions.transaction_id = ?
          AND actions.operation = 'learning.deactivateEmployee'
      `).get(deactivation.transactionId) as
        | { status: string }
        | undefined;
      return row?.status === 'SUCCESS' ? row : undefined;
    });
    expect(learning.requests).toContainEqual(expect.objectContaining({
      method: 'PATCH',
      path: '/employees/learning-employee-702',
      body: { active: false },
    }));
  }, 45_000);

  it('resumes a durable schedule through cleanup after a lease restart', async () => {
    const definition = {
      processName: 'e2e-recovery',
      sourceSystem: 'hr',
      recurrence: {
        type: 'hourly' as const,
        minute: 0,
      },
      timeZone: 'UTC',
    };
    const recoveredEmployee = {
      id: 901,
      employeeId: 'recovered-employee',
      email: 'recovered@example.test',
      firstName: 'Recovered',
      lastName: 'Employee',
    };
    const initialDatabase = initializeDatabase(
      databasePath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
      (context) => ({
        ...bridgekitSystemContribution.syncPersistenceContributions!(
          context,
        ),
        bootstrapActivation:
          createEmployeeBootstrapActivationContribution(context),
      }),
    );
    await createSqliteAsyncAppPersistence(initialDatabase).migrate(
      personEmployeeEntityPersistence,
      getPersonEmployeeRegistry(),
    );
    initialDatabase.ensurePollingEntities(
      { id: LEARNING_SYSTEM_ID, name: 'Learning', connectionType: 'api' },
      {
        id: EMPLOYEE_ENTITY_ID,
        name: 'Employee',
        schema: {
          identifierFields: ['employeeId', 'email'],
          externalIdField: 'id',
        },
      },
    );
    const schedule = new SyncScheduleService(initialDatabase);
    const claimedAt = new Date('2026-01-10T10:30:00.000Z');
    schedule.register(
      definition,
      new Date('2026-01-10T09:30:00.000Z'),
    );
    let now = claimedAt;
    let firstClaimId: string | undefined;
    let finishInitialClaim!: () => void;
    let markInitialClaimStarted!: () => void;
    const initialClaimFinished = new Promise<void>((resolve) => {
      finishInitialClaim = resolve;
    });
    const initialClaimStarted = new Promise<void>((resolve) => {
      markInitialClaimStarted = resolve;
    });
    const initialWorker = new SyncScheduleWorker(schedule, [definition], {
      owner: 'e2e-worker-a',
      clock: () => now,
      leaseDurationMs: 1_000,
      processClaim: async (claim) => {
        firstClaimId = claim.id;
        markInitialClaimStarted();
        await initialClaimFinished;
        throw new Error('simulated process restart');
      },
    });
    const initialRun = initialWorker.run();
    await initialClaimStarted;
    await expect(schedule.advance(definition, {
      owner: 'e2e-worker-b',
      clock: () => now,
      leaseDurationMs: 1_000,
      processClaim: vi.fn(),
    })).resolves.toEqual({
      status: 'IDLE',
      processName: definition.processName,
    });
    now = new Date(claimedAt.getTime() + 2_000);
    finishInitialClaim();
    await expect(initialRun).resolves.toBe(0);
    initialDatabase.close();

    const recoveredDatabase = initializeDatabase(
      databasePath,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
      (context) =>
        bridgekitSystemContribution.syncPersistenceContributions!(
          context,
        ),
    );
    await createSqliteAsyncAppPersistence(recoveredDatabase).migrate(
      personEmployeeEntityPersistence,
      getPersonEmployeeRegistry(),
    );
    const recoveredSchedule = new SyncScheduleService(recoveredDatabase);
    const resumedClaims: string[] = [];
    const resumedWorker = new SyncScheduleWorker(
      recoveredSchedule,
      [definition],
      {
        owner: 'e2e-resumed-worker',
        now: new Date(claimedAt.getTime() + 3_000),
        processClaim: async (claim) => {
          resumedClaims.push(claim.id);
          const processed = await runHrEmployeeSync({
            appDatabase: recoveredDatabase,
            hrPollingDriver: createHrEmployeePollingDriverFixture({
              listEmployees: () => [recoveredEmployee],
            }),
            syncRunId: claim.id,
            triggerId: claim.triggerId,
          });
          return {
            pollingRunId: processed.pollingRunId,
            reconciliation: {
              sourceSystemId: 'system-hr',
              targetSystemId: 'system-learning',
              entityId: 'entity-employee',
              matchedCount: Math.max(
                processed.recordCount - processed.reviewCount,
                0,
              ),
              unmappedCount: 0,
              pendingManualReviewCount: processed.reviewCount,
              status: processed.status === 'COMPLETE' ? 'SUCCESS' : 'PARTIAL',
              policySatisfied: processed.reviewCount === 0,
            },
          };
        },
      },
    );
    await resumedWorker.run();
    expect(resumedClaims).toEqual([firstClaimId]);
    expect(recoveredDatabase.prepare(`
      SELECT phase
      FROM sync_runs
      WHERE id = ?
    `).get(firstClaimId)).toEqual({ phase: 'ACTIONS_READY' });
    recoveredDatabase.close();

    const cleanupProbeDatabase = initializeDatabase(databasePath);
    cleanupProbeDatabase.prepare(`
      INSERT INTO polling_runs (
        id, system_id, entity_id, completed_at, record_count, status
      ) VALUES (
        'expired-cleanup-probe', 'system-hr', 'entity-employee',
        datetime('now', '-40 days'), 1, 'SUCCESS'
      )
    `).run();
    cleanupProbeDatabase.close();
    await runCleanupWorker({
      dbPath: databasePath,
      retentionDays: 30,
      syncRetentionDays: 1,
    });
    const cleanupDatabase = initializeDatabase(databasePath);
    expect(cleanupDatabase.prepare(`
      SELECT id FROM polling_runs WHERE id = 'expired-cleanup-probe'
    `).get()).toBeUndefined();
    cleanupDatabase.close();
  });

  it.each([
    {
      connection: 'sqlite',
      branchEnvironment: {},
      expectedError: 'LEARNING_CONNECTION_STRING is required for sqlite system learning',
    },
    {
      connection: 'api',
      branchEnvironment: {
        LEARNING_API_URL: 'https://learning.example.test',
      },
      expectedError: 'LEARNING_API_TOKEN is required for api system learning',
    },
  ])('rejects an incomplete Learning $connection target configuration',
    async ({ connection, branchEnvironment, expectedError }) => {
      delete process.env.LEARNING_CONNECTION_STRING;
      delete process.env.LEARNING_API_URL;
      delete process.env.LEARNING_API_TOKEN;
      Object.assign(process.env, {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: databasePath,
        LEARNING_CONNECTION_TYPE: connection,
        HMAC_VERIFY: 'false',
        MOCK_OUTBOUND: 'false',
        ...branchEnvironment,
      });

      vi.resetModules();
      const { main } = await import('../server.js');
      await expect(main({
        host: '127.0.0.1',
        port: 0,
        registerSignalHandlers: false,
      })).rejects.toThrow(expectedError);
    });
});
