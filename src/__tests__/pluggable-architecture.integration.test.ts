// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createSqliteAsyncAppPersistence,
  initializeDatabase as initializeDatabaseWithContribution,
  type AppPersistence,
  type DatabaseConnection,
} from '../../packages/engine/src/persistence/database.js';
import {
  createPersonEmployeeActionOperationRegistry,
  getPersonEmployeeRegistry,
} from '../../apps/example/src/systems/contracts/person-employee.registry.js';
import { EmployeeMatchingRules } from '../../apps/example/src/systems/app/entities/employee.js';
import {
  pollHrEmployees,
  reconcileEmployeeRecords,
} from '../../apps/example/src/systems/app/processes.js';
import { InMemoryLearningClient } from '../../apps/example/src/drivers/cornerstone/learning-client.js';
import {
  SqliteHrEmployeePollingDriver,
} from '../../apps/example/src/drivers/sqlite/hr-employee-polling-driver.js';
import {
  ActionDeliveryDriverRegistry,
} from '@niceandjunky/bridgekit-engine';
import { AppClientError, AppDatabaseClient } from '../../packages/engine/src/workflows/app-client.js';
import {
  EngineWebhookAcceptor,
} from '../../packages/engine/src/webhooks/webhook-acceptor.js';
import {
  WebhookHandler,
  type WebhookResult,
} from '../../packages/engine/src/webhooks/handler.js';
import { PayloadValidator } from '../../packages/engine/src/webhooks/payload-validator.js';
import {
  getSyncEngineTar,
  type WebhookEngineTar,
} from '../../packages/engine/src/persistence/engine-tar.js';
import { TriggerProcessor } from '../../packages/engine/src/workflows/trigger-processor.js';
import { ActionDelivery } from '../../packages/engine/src/workflows/action-delivery.js';
import {
  bootstrap,
} from '../../apps/example/test/support/example-bootstrap.js';
import {
  bridgekitSystemContribution,
  createBridgekitProcessReactionRegistry,
} from '../../apps/example/src/systems/contribution.js';
import hostProcessContribution from './fixtures/host-process-contribution.js';
import syntheticClientContribution from './fixtures/synthetic-client-contribution.js';
import {
  personEmployeeEntityPersistence,
} from '../../apps/example/src/systems/app/entity-persistence.js';

const HR_SYSTEM_ID = 'system-hr';
const LEARNING_SYSTEM_ID = 'system-learning';
const EMPLOYEE_ENTITY_ID = 'entity-employee';

async function initializeDatabase(
  dbPath?: string,
): Promise<DatabaseConnection> {
  const database = initializeDatabaseWithContribution(
    dbPath,
    getPersonEmployeeRegistry(),
    personEmployeeEntityPersistence,
    (context) =>
      bridgekitSystemContribution.syncPersistenceContributions!(
        context,
      ),
  );
  await createSqliteAsyncAppPersistence(database).migrate(
    personEmployeeEntityPersistence,
    getPersonEmployeeRegistry(),
  );
  return database;
}

function createWebhookHandler(
  database: AppPersistence,
  tar: WebhookEngineTar = getSyncEngineTar(database),
): WebhookHandler {
  return new WebhookHandler(
    { webhookSecrets: {}, hmacVerify: false },
    new PayloadValidator(),
    new EngineWebhookAcceptor(tar),
  );
}

function acceptedTriggerId(result: WebhookResult): string {
  if (result.outcome !== 'ACCEPTED') {
    throw new Error('Expected accepted webhook');
  }
  return result.triggerId;
}

function seedHrDatabase(employees: Array<Record<string, unknown>>): Database.Database {
  const database = new Database(':memory:');
  database.exec(`
    CREATE TABLE employees (
      id INTEGER PRIMARY KEY,
      email TEXT NOT NULL,
      firstName TEXT NOT NULL,
      lastName TEXT NOT NULL
    )
  `);
  const insert = database.prepare(`
    INSERT INTO employees (id, email, firstName, lastName)
    VALUES (?, ?, ?, ?)
  `);
  for (const employee of employees) {
    insert.run(
      employee.id,
      employee.email,
      employee.firstName,
      employee.lastName,
    );
  }
  return database;
}

function seedLearningSnapshot(
  database: DatabaseConnection,
  externalId: string,
  employee: Record<string, unknown>,
): void {
  database.prepare(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES (?, 'Learning', 'mysql', 1)
    ON CONFLICT(id) DO NOTHING
  `).run(LEARNING_SYSTEM_ID);
  database.prepare(`
    INSERT INTO polling_runs (
      id, system_id, entity_id, record_count, status
    ) VALUES ('learning-polling-run-1', ?, ?, 1, 'SUCCESS')
    ON CONFLICT(id) DO NOTHING
  `).run(LEARNING_SYSTEM_ID, EMPLOYEE_ENTITY_ID);
  database.prepare(`
    INSERT INTO sync_logs (
      id, system_id, entity_id, external_id, identifier, payload,
      identity_projection, transfer_projection, source_representation,
      observation_metadata, sync_run_id, polling_run_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `learning-${externalId}`,
    LEARNING_SYSTEM_ID,
    EMPLOYEE_ENTITY_ID,
    externalId,
    employee.email,
    JSON.stringify(employee),
    JSON.stringify(employee),
    JSON.stringify(employee),
    JSON.stringify(employee),
    '{}',
    'learning-snapshot-1',
    'learning-polling-run-1',
  );
}

function cloudEvent(
  id: string,
  data: Record<string, unknown>,
  type = 'hr.event',
) {
  return {
    specversion: '1.0' as const,
    type,
    source: 'hr',
    id,
    data,
  };
}

describe('pluggable architecture integration', () => {
  let database: DatabaseConnection;
  let hrDatabase: Database.Database;

  beforeEach(async () => {
    database = await initializeDatabase(':memory:');
  });

  afterEach(() => {
    hrDatabase?.close();
    database.close();
  });

  it('defines the synthetic Client Project through public package contracts', () => {
    expect(syntheticClientContribution.systems.map(({ name, role }) => ({
      name,
      role,
    }))).toEqual([{
      name: 'source',
      role: 'source',
    }, {
      name: 'destination',
      role: 'destination',
    }]);
    expect(syntheticClientContribution.processes.map((process) => ({
      event: process.event,
      sourceSystem: process.sourceSystem,
      targetSystem: process.targetSystem,
    }))).toEqual([{
      event: 'record-created',
      sourceSystem: 'source',
      targetSystem: 'destination',
    }]);
  });

  it('persists Actions from a host Process Reaction contribution', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'bridgekit-host-process-'));
    const databasePath = path.join(directory, 'app.db');
    let processingJob: {
      path: string;
      worker: {
        execArgv?: string[];
        workerData: Readonly<Record<string, unknown>>;
      };
    } | undefined;
    const context = await bootstrap({
      contribution: hostProcessContribution,
      processReactionModule: new URL(
        './fixtures/host-process-contribution.ts',
        import.meta.url,
      ).href,
      actionDeliveryDriverModule: new URL(
        './fixtures/host-process-contribution.ts',
        import.meta.url,
      ).href,
      environment: {
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: databasePath,
      },
      dependencies: {
        createWorkerScheduler: vi.fn().mockImplementation(({ jobs }) => {
          processingJob = jobs.find(
            (job: { name: string }) => job.name === 'processing-worker',
          );
          return {
            start: vi.fn(),
            stop: vi.fn(),
          };
        }),
        logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      },
    });
    const webhookHandler = createWebhookHandler(context.database);
    const result = await webhookHandler.handleWebhook(
      'hr',
      'member-created',
      cloudEvent('host-event-1', {
        memberId: 'member-42',
      }, 'hr.member-created'),
    );
    const transactionId = acceptedTriggerId(result);

    expect(processingJob).toBeDefined();
    await new Promise<void>((resolve, reject) => {
      const worker = new Worker(processingJob!.path, {
        workerData: processingJob!.worker.workerData,
        execArgv: processingJob!.worker.execArgv,
      });
      worker.once('error', reject);
      worker.once('exit', (code) => {
        if (code === 0) resolve();
        else reject(new Error(`Processing worker exited with code ${code}`));
      });
    });
    expect(context.database.prepare(`
      SELECT target_system, operation, transformed_payload, status
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({
      target_system: 'learning',
      operation: 'host.provisionMember',
      transformed_payload: '{"memberId":"member-42"}',
      status: 'PENDING',
    });
    context.database.close();
    rmSync(directory, { recursive: true });
  });

  it('categorizes reconciliation matches and records sync-policy outcomes', async () => {
    const employees = [
      {
        id: 1,
        email: 'exact@example.test',
        firstName: 'Exact',
        lastName: 'Match',
      },
      {
        id: 2,
        email: 'partial@example.test',
        firstName: 'Partial',
        lastName: 'Source',
      },
      {
        id: 3,
        email: 'conflict@example.test',
        firstName: 'Conflicting',
        lastName: 'Match',
      },
      {
        id: 4,
        email: 'unmatched@example.test',
        firstName: 'No',
        lastName: 'Target',
      },
    ];
    hrDatabase = seedHrDatabase(employees);
    await pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDatabase),
      syncRunId: 'hr-poll-categorization',
    });

    seedLearningSnapshot(database, 'exact-learning', employees[0]);
    seedLearningSnapshot(database, 'partial-learning', {
      ...employees[1],
      id: 'partial-learning',
      lastName: 'Different',
    });
    seedLearningSnapshot(database, 'conflict-learning-a', {
      ...employees[2],
      id: 'conflict-learning-a',
    });
    seedLearningSnapshot(database, 'conflict-learning-b', {
      ...employees[2],
      id: 'conflict-learning-b',
    });

    const result = await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
      matchingRules: EmployeeMatchingRules,
      syncPolicy: {
        fullCoverage: true,
        exclusive: true,
      },
    });

    expect(result).toMatchObject({
      matchedCount: 3,
      unmappedCount: 0,
      pendingManualReviewCount: 5,
      policySatisfied: false,
      status: 'PARTIAL',
    });
    expect(database.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
      ORDER BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'MAPPED', count: 3 },
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 5 },
    ]);
    expect(database.prepare(`
      SELECT external_id, reconciliation_state
      FROM sync_logs
      ORDER BY external_id
    `).all()).toEqual([
      {
        external_id: '1',
        reconciliation_state: 'MAPPED',
      },
      {
        external_id: '2',
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
      },
      {
        external_id: '3',
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
      },
      {
        external_id: '4',
        reconciliation_state: 'MAPPED',
      },
      {
        external_id: 'conflict-learning-a',
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
      },
      {
        external_id: 'conflict-learning-b',
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
      },
      {
        external_id: 'exact-learning',
        reconciliation_state: 'MAPPED',
      },
      {
        external_id: 'partial-learning',
        reconciliation_state: 'PENDING_MANUAL_REVIEW',
      },
    ]);
    expect(database.prepare(`
      SELECT policy_satisfied, status
      FROM reconciliation_runs
      WHERE id = ?
    `).get(result.runId)).toEqual({
      policy_satisfied: 0,
      status: 'PARTIAL',
    });
  });

  it('records a satisfied policy for complete exclusive reconciliation', async () => {
    const employee = {
      id: 5,
      email: 'complete@example.test',
      firstName: 'Complete',
      lastName: 'Mapping',
    };
    hrDatabase = seedHrDatabase([employee]);
    await pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDatabase),
      syncRunId: 'hr-poll-complete',
    });
    seedLearningSnapshot(database, 'complete-learning', employee);

    const result = await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
      matchingRules: EmployeeMatchingRules,
      syncPolicy: {
        fullCoverage: true,
        exclusive: true,
      },
    });

    expect(result).toMatchObject({
      matchedCount: 2,
      unmappedCount: 0,
      pendingManualReviewCount: 0,
      policySatisfied: true,
      status: 'SUCCESS',
    });
    expect(database.prepare(`
      SELECT policy_satisfied, status
      FROM reconciliation_runs
      WHERE id = ?
    `).get(result.runId)).toEqual({
      policy_satisfied: 1,
      status: 'SUCCESS',
    });
  });

  it('normalises identity alternatives when another field is missing', async () => {
    hrDatabase = seedHrDatabase([
      {
        id: 6,
        email: ' ADA@Example.Test ',
        firstName: ' Ada ',
        lastName: 'Lovelace',
      },
      {
        id: 7,
        email: 'missing-full@example.test',
        firstName: 'Missing',
        lastName: 'Email',
      },
    ]);
    await pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDatabase),
      syncRunId: 'hr-poll-normalisation',
    });
    seedLearningSnapshot(database, 'normalised-learning', {
      id: 'normalised-learning',
      email: 'ada@example.test',
      firstName: 'ada',
      lastName: ' LOVELACE ',
    });
    seedLearningSnapshot(database, 'missing-full-learning', {
      id: 'missing-full-learning',
      firstName: 'missing',
      lastName: 'email',
    });

    await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
    });

    expect(database.prepare(`
      SELECT external_id, reconciliation_state
      FROM sync_logs
      ORDER BY external_id
    `).all()).toEqual([
      {
        external_id: '6',
        reconciliation_state: 'MAPPED',
      },
      {
        external_id: '7',
        reconciliation_state: 'MAPPED',
      },
      {
        external_id: 'missing-full-learning',
        reconciliation_state: 'MAPPED',
      },
      {
        external_id: 'normalised-learning',
        reconciliation_state: 'MAPPED',
      },
    ]);
  });

  it('reviews authoritative ambiguity and archives superseded candidates', async () => {
    hrDatabase = seedHrDatabase([
      {
        id: 8,
        email: 'shared@example.test',
        firstName: 'Avery',
        lastName: 'One',
      },
      {
        id: 9,
        email: 'shared@example.test',
        firstName: 'Avery',
        lastName: 'Two',
      },
    ]);
    await pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDatabase),
      syncRunId: 'hr-poll-authority',
    });
    seedLearningSnapshot(database, 'authority-learning', {
      id: 'authority-learning',
      email: 'shared@example.test',
      firstName: 'Avery',
      lastName: 'Target',
    });

    await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
    });

    expect(database.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 3 },
    ]);

    database.prepare(`
        INSERT INTO polling_runs (
          id, system_id, entity_id, record_count, status
        ) VALUES ('learning-polling-run-2', ?, ?, 1, 'SUCCESS')
    `).run(LEARNING_SYSTEM_ID, EMPLOYEE_ENTITY_ID);

    database.prepare(`
      INSERT INTO sync_logs (
          id, system_id, entity_id, external_id, identifier, payload,
          identity_projection, transfer_projection, source_representation,
          observation_metadata, sync_run_id, polling_run_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'authority-learning-latest',
      LEARNING_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
      'authority-learning',
      'different@example.test',
      JSON.stringify({
        id: 'authority-learning',
        email: 'different@example.test',
        firstName: 'Avery',
        lastName: 'Target',
      }),
      JSON.stringify({
        id: 'authority-learning',
        email: 'different@example.test',
        firstName: 'Avery',
        lastName: 'Target',
      }),
      JSON.stringify({
        id: 'authority-learning',
        email: 'different@example.test',
        firstName: 'Avery',
        lastName: 'Target',
      }),
      JSON.stringify({
        id: 'authority-learning',
        email: 'different@example.test',
        firstName: 'Avery',
        lastName: 'Target',
      }),
      '{}',
      'learning-snapshot-2',
      'learning-polling-run-2',
    );

    await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
    });

    expect(database.prepare(`
      SELECT state, COUNT(*) AS count
      FROM mappings
      GROUP BY state
      ORDER BY state
    `).all()).toEqual([
      { state: 'ARCHIVED', count: 1 },
      { state: 'PENDING_MANUAL_REVIEW', count: 2 },
      { state: 'UNMAPPED', count: 1 },
    ]);
  });

  it('keeps duplicate evidence in review during bootstrap and retained reconciliation', async () => {
    hrDatabase = seedHrDatabase([
      {
        id: 10,
        email: 'duplicate@example.test',
        firstName: 'Avery',
        lastName: 'One',
      },
      {
        id: 11,
        email: 'duplicate@example.test',
        firstName: 'Avery',
        lastName: 'Two',
      },
    ]);
    await pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDatabase),
      syncRunId: 'hr-poll-duplicate-bootstrap',
    });
    seedLearningSnapshot(database, 'duplicate-learning', {
      id: 'duplicate-learning',
      email: 'duplicate@example.test',
      firstName: 'Avery',
      lastName: 'Target',
    });
    const dependencies = {
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
    };

    await reconcileEmployeeRecords(dependencies);
    await reconcileEmployeeRecords(dependencies);

    expect(database.prepare(`
      SELECT reconciliation_state, COUNT(*) AS count
      FROM sync_logs
      GROUP BY reconciliation_state
    `).all()).toEqual([
      { reconciliation_state: 'PENDING_MANUAL_REVIEW', count: 3 },
    ]);
    expect(database.prepare(`
      SELECT state, COUNT(*) AS count
      FROM mappings
      GROUP BY state
    `).all()).toEqual([
      { state: 'PENDING_MANUAL_REVIEW', count: 3 },
    ]);
    expect(database.prepare(
      'SELECT COUNT(*) AS count FROM actions',
    ).get()).toEqual({ count: 0 });
  });

  it('uses reconciled identities through delivery, retry, and mutation', async () => {
    const manager = {
      id: 7,
      email: 'manager@example.test',
      firstName: 'Morgan',
      lastName: 'Manager',
    };
    hrDatabase = seedHrDatabase([manager]);
    await pollHrEmployees({
      appDatabase: database,
      hrPollingDriver: new SqliteHrEmployeePollingDriver(hrDatabase),
      syncRunId: 'hr-poll-1',
    });
    seedLearningSnapshot(database, 'learning-manager-9', manager);
    await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: HR_SYSTEM_ID,
      targetSystemId: LEARNING_SYSTEM_ID,
      entityId: EMPLOYEE_ENTITY_ID,
      matchingRules: EmployeeMatchingRules,
    });

    const learningClient = new InMemoryLearningClient('learning-employee-42');
    const webhookHandler = createWebhookHandler(database);
    const event = cloudEvent('event-employee-42', {
      id: 42,
      employeeId: 'employee-42',
      email: 'employee42@example.test',
      firstName: 'Avery',
      lastName: 'Stone',
      managerId: manager.id,
    }, 'hr.new-employee-joins');
    const result = await webhookHandler.handleWebhook(
      'hr',
      'new-employee-joins',
      event,
    );
    const transactionId = acceptedTriggerId(result);

    expect(result.outcome).toBe('ACCEPTED');
    expect(database.prepare(`
      SELECT status FROM triggers WHERE id = ?
    `).get(transactionId)).toEqual({ status: 'pending' });
    expect(learningClient.requests).toEqual([]);
    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM actions WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count FROM results WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ count: 0 });

    const asyncPersistence = createSqliteAsyncAppPersistence(database);
    const appClient = new AppDatabaseClient(
      asyncPersistence,
      personEmployeeEntityPersistence,
    );
    const processor = new TriggerProcessor(asyncPersistence, {
      appClient,
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      entityPersistence: personEmployeeEntityPersistence,
      processReactionRegistry: createBridgekitProcessReactionRegistry(),
    });
    let clockTime = new Date('2026-12-23T12:00:00.000Z');
    const delivery = new ActionDelivery(asyncPersistence, {
      appClient,
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      connectionTypes: { learning: 'api' },
      driverRegistry: new ActionDeliveryDriverRegistry()
        .register('learning', 'api', learningClient),
      now: () => clockTime,
    });

    expect(await processor.processPending()).toBe(1);
    const action = database.prepare(`
      SELECT mapping_intent
      FROM actions
      WHERE transaction_id = ? AND action_index = 0
    `).get(transactionId) as { mapping_intent: string };
    const canonicalEmployeeId = (
      JSON.parse(action.mapping_intent) as { internalId: string }
    ).internalId;
    vi.spyOn(appClient, 'persistDeliveryState').mockRejectedValueOnce(
      new AppClientError(
        'persistDeliveryState',
        'DATABASE_UNAVAILABLE',
        new Error('temporary APP write failure'),
      ),
    );
    expect(await delivery.processPending()).toBe(1);
    expect(database.prepare(`
      SELECT status, http_status, response_payload
      FROM results
      WHERE transaction_id = ? AND action_index = 0
    `).get(transactionId)).toMatchObject({
      status: 'RETRY_PENDING',
      http_status: 201,
    });
    expect(database.prepare(`
      SELECT status FROM triggers WHERE id = ?
    `).get(transactionId)).toEqual({ status: 'processed' });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = ?
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(
      EMPLOYEE_ENTITY_ID,
      canonicalEmployeeId,
      LEARNING_SYSTEM_ID,
    )).toEqual({ count: 0 });

    clockTime = new Date('2026-12-24T12:00:00.000Z');
    expect(await delivery.processPending()).toBe(1);
    const resolvedCanonicalEmployeeId = await appClient.resolveCanonicalIdentity(
      EMPLOYEE_ENTITY_ID,
      'hr',
      '42',
    );
    expect(resolvedCanonicalEmployeeId).toBe(canonicalEmployeeId);
    expect(learningClient.requests).toHaveLength(1);
    expect(learningClient.requests).toEqual([{
      payload: {
        employeeId: 'employee-42',
        email: 'employee42@example.test',
        firstName: 'Avery',
        lastName: 'Stone',
        managerId: 'learning-manager-9',
      },
      idempotencyKey: `${transactionId}#0#action`,
    }]);
    expect(database.prepare(`
      SELECT status FROM triggers WHERE id = ?
    `).get(transactionId)).toEqual({ status: 'processed' });
    expect(await appClient.resolveMapping(
      EMPLOYEE_ENTITY_ID,
      canonicalEmployeeId,
      LEARNING_SYSTEM_ID,
    )).toBe('learning-employee-42');
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = ?
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(
      EMPLOYEE_ENTITY_ID,
      canonicalEmployeeId,
      LEARNING_SYSTEM_ID,
    )).toEqual({ count: 1 });

    const tar = database.prepare(`
      SELECT
        trigger_log.idempotency_key AS trigger_key,
        action_log.action_index,
        action_log.idempotency_key AS action_key,
        result_log.idempotency_key AS result_key,
        result_log.http_status,
        result_log.status
      FROM triggers AS trigger_log
      JOIN actions AS action_log
        ON action_log.transaction_id = trigger_log.id
      JOIN results AS result_log
        ON result_log.transaction_id = trigger_log.id
        AND result_log.action_index = action_log.action_index
      WHERE trigger_log.id = ?
    `).get(transactionId);
    expect(tar).toEqual({
      trigger_key: `${transactionId}#trigger`,
      action_index: 0,
      action_key: `${transactionId}#0#action`,
      result_key: `${transactionId}#0#result`,
      http_status: 201,
      status: 'SUCCESS',
    });
    expect(database.prepare(`
      SELECT
        (SELECT COUNT(*) FROM actions WHERE transaction_id = ?) AS actions,
        (SELECT COUNT(*) FROM results WHERE transaction_id = ?) AS results
    `).get(transactionId, transactionId)).toEqual({
      actions: 1,
      results: 1,
    });
    const updateResult = await webhookHandler.handleWebhook(
      'hr',
      'employee-updated',
      cloudEvent('event-employee-42-update', {
        id: 42,
        employeeId: 'employee-42',
        department: 'Platform',
        managerId: manager.id,
      }, 'hr.employee-updated'),
    );
    const updateTransactionId = acceptedTriggerId(updateResult);
    expect(updateResult.outcome).toBe('ACCEPTED');
    expect(await processor.processPending()).toBe(1);
    expect(await delivery.processPending()).toBe(1);
    expect(learningClient.updateRequests).toEqual([{
      employeeId: 'learning-employee-42',
      payload: {
        employeeId: 'employee-42',
        department: 'Platform',
        managerId: 'learning-manager-9',
      },
      idempotencyKey: `${updateTransactionId}#0#action`,
    }]);
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM mappings
      WHERE entity_id = ?
        AND internal_id = ?
        AND system_id = ?
        AND state = 'MAPPED'
    `).get(
      EMPLOYEE_ENTITY_ID,
      canonicalEmployeeId,
      LEARNING_SYSTEM_ID,
    )).toEqual({ count: 1 });
  });

  it('records canonical pre-delivery failure without delivering a missing-manager event', async () => {
    const webhookHandler = createWebhookHandler(database);
    database.prepare(`
      INSERT INTO systems (id, name, type, enabled)
      VALUES (?, 'Learning', 'mysql', 1)
      ON CONFLICT(id) DO NOTHING
    `).run(LEARNING_SYSTEM_ID);
    const event = cloudEvent('event-missing-manager', {
      id: 43,
      employeeId: 'employee-without-manager-mapping',
      email: 'orphan@example.test',
      firstName: 'Orphan',
      lastName: 'Employee',
      managerId: 8,
    }, 'hr.new-employee-joins');
    const result = await webhookHandler.handleWebhook(
      'hr',
      'new-employee-joins',
      event,
    );
    const transactionId = acceptedTriggerId(result);
    const learningClient = new InMemoryLearningClient();

    expect(await new TriggerProcessor(database, {
      appClient: new AppDatabaseClient(
        database,
        personEmployeeEntityPersistence,
      ),
      operationRegistry: createPersonEmployeeActionOperationRegistry(),
      entityPersistence: personEmployeeEntityPersistence,
      processReactionRegistry: createBridgekitProcessReactionRegistry(),
    }).processPending()).toBe(0);

    expect(learningClient.requests).toEqual([]);
    expect(database.prepare(`
      SELECT status FROM triggers WHERE id = ?
    `).get(transactionId)).toEqual({ status: 'failed' });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM actions
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ count: 0 });
    expect(database.prepare(`
      SELECT COUNT(*) AS count
      FROM results
      WHERE transaction_id = ?
    `).get(transactionId)).toEqual({ count: 0 });
  });
});
