// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  EntityPersistenceRegistry,
} from '../../src/contracts/entity-persistence.js';
import type {
  ActivateBootstrapReviewInput,
  SyncBootstrapActivationResult,
  SyncBootstrapReport,
} from '../../src/contracts/sync-persistence.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import { fixtureEntityPersistence } from './fixture-persistence.js';

interface FixtureSnapshotRecord {
  id: string | number;
  employeeId?: string;
  firstName: string;
  lastName: string;
  email: string;
  department?: string;
  startDate?: string;
}

interface FixtureSnapshotSource {
  listEmployees(): readonly FixtureSnapshotRecord[] |
    Promise<readonly FixtureSnapshotRecord[]>;
}

export interface RunFixtureBootstrapOptions {
  appDatabase: DatabaseConnection;
  hrEmployeeSource: FixtureSnapshotSource;
  learningEmployeeSource: FixtureSnapshotSource;
  allowEmptySnapshot?: boolean;
  contractRegistry?: unknown;
}

export async function runEmployeeBootstrap(
  options: RunFixtureBootstrapOptions,
): Promise<SyncBootstrapReport> {
  const database = options.appDatabase;
  const bootstrapRunId = randomUUID();
  const syncRunId = randomUUID();
  const sourcePollingRunId = randomUUID();
  const targetPollingRunId = randomUUID();
  const sourceRecords = [...await options.hrEmployeeSource.listEmployees()];
  const targetRecords = [...await options.learningEmployeeSource.listEmployees()];
  if (
    sourceRecords.length === 0 ||
    (targetRecords.length === 0 && options.allowEmptySnapshot !== true)
  ) {
    throw new Error('Fixture snapshot cannot be empty');
  }
  database.beginSyncBootstrap({
    bootstrapRunId,
    syncRunId,
    processName: 'fixture-source-target',
    sourceSystemId: 'system-hr',
    targetSystemId: 'system-learning',
    entityId: 'entity-employee',
  });
  insertPollingRun(
    database,
    sourcePollingRunId,
    'system-hr',
    sourceRecords.length,
  );
  insertPollingRun(
    database,
    targetPollingRunId,
    'system-learning',
    targetRecords.length,
  );
  for (const record of sourceRecords) {
    insertSnapshotLog(
      database,
      sourcePollingRunId,
      'system-hr',
      record,
    );
  }
  for (const record of targetRecords) {
    insertSnapshotLog(
      database,
      targetPollingRunId,
      'system-learning',
      record,
    );
  }
  const targetByIdentity = new Map(
    targetRecords.map((record) => [
      record.email.trim().toLowerCase(),
      record,
    ]),
  );
  const records = [
    ...sourceRecords.map((record) => {
      const target = targetByIdentity.get(record.email.trim().toLowerCase());
      return {
        systemId: 'system-hr',
        externalId: String(record.id),
        outcome: target === undefined
          ? 'PLANNED_CREATE' as const
          : 'AUTO_MATCH' as const,
        reason: target === undefined
          ? 'SOURCE_ONLY' as const
          : 'UNIQUE_FULL_MATCH' as const,
        candidateIds: target === undefined ? [] : [String(target.id)],
      };
    }),
    ...targetRecords.map((record) => ({
      systemId: 'system-learning',
      externalId: String(record.id),
      outcome: 'AUTO_MATCH' as const,
      reason: 'UNIQUE_FULL_MATCH' as const,
      candidateIds: [
        String(sourceRecords.find((source) =>
          source.email.trim().toLowerCase() ===
            record.email.trim().toLowerCase(),
        )?.id ?? ''),
      ].filter(Boolean),
    })),
  ];
  const report: SyncBootstrapReport = {
    bootstrapRunId,
    syncRunId,
    processName: 'fixture-source-target',
    sourceSystemId: 'system-hr',
    targetSystemId: 'system-learning',
    sourcePollingRunId,
    targetPollingRunId,
    status: 'SUCCESS',
    records,
    counts: {
      total: records.length,
      autoMatches: records.filter(({ outcome }) =>
        outcome === 'AUTO_MATCH',
      ).length,
      plannedCreates: records.filter(({ outcome }) =>
        outcome === 'PLANNED_CREATE',
      ).length,
      unmanaged: 0,
      pendingManualReview: 0,
    },
  };
  database.completeSyncBootstrap(report);
  return report;
}

export function activateEmployeeBootstrap(
  database: DatabaseConnection,
  input: ActivateBootstrapReviewInput,
): SyncBootstrapActivationResult {
  const activation = database.activateSyncBootstrapReview(input);
  const plan = database.getSyncBootstrapActivationPlan(input.bootstrapRunId);
  const persistence = new EntityPersistenceRegistry(
    fixtureEntityPersistence,
  );
  const internalIds = new Map<string, string>();
  const actions = plan.records.flatMap((record) => {
    const source = record.sourcePayload as FixtureSnapshotRecord;
    const existing = database.resolveCanonicalIdentity(
      plan.entityId,
      plan.sourceSystemId,
      record.sourceSystemRecordId,
    );
    const internalId = existing ?? persistence.materialize(database, {
      entityId: plan.entityId,
      sourceSystem: 'hr',
      sourceExternalId: record.sourceSystemRecordId,
      employeeId: source.employeeId?.trim().toLowerCase(),
      person: {
        firstName: source.firstName,
        lastName: source.lastName,
        email: source.email,
      },
    }).internalId;
    internalIds.set(record.sourceSystemRecordId, internalId);
    database.replaceMapping(
      plan.entityId,
      internalId,
      plan.sourceSystemId,
      record.sourceSystemRecordId,
    );
    if (record.targetSystemRecordId !== undefined) {
      database.replaceMapping(
        plan.entityId,
        internalId,
        plan.targetSystemId,
        record.targetSystemRecordId,
      );
    }
    const sourceLog = database.listSyncLogsForPollingRun(
      record.sourcePollingRunId,
      plan.sourceSystemId,
      plan.entityId,
    ).find(({ external_id }) =>
      external_id === record.sourceSystemRecordId,
    );
    if (sourceLog === undefined) {
      throw new Error('Fixture source log was not found during activation');
    }
    database.upsertDesiredProjection(plan.entityId, {
      log: sourceLog,
      internalId,
      targetSystemId: plan.targetSystemId,
      projection: record.desiredProjection,
      sourcePresent: true,
      ...(record.deliveredProjection === undefined
        ? {}
        : { deliveredProjection: record.deliveredProjection }),
    });
    if (
      record.targetSystemRecordId !== undefined &&
      projectionsEqual(
        record.desiredProjection,
        record.deliveredProjection,
      )
    ) {
      return [];
    }
    return [{
      actionIndex: 0,
      targetSystem: 'learning',
      transformedPayload: record.desiredProjection,
      operation: record.targetSystemRecordId === undefined
        ? 'learning.createEmployee'
        : 'learning.updateEmployee',
      ...(record.targetSystemRecordId === undefined
        ? {}
        : { targetId: record.targetSystemRecordId }),
      mappingIntent: {
        entityId: plan.entityId,
        internalId,
        targetSystem: 'learning',
        ...(record.targetSystemRecordId === undefined
          ? {}
          : { externalId: record.targetSystemRecordId }),
        sourceSystem: 'hr',
        sourceExternalId: record.sourceSystemRecordId,
        deliveredProjection: record.desiredProjection,
      },
    }];
  });
  for (let index = 0; index < actions.length; index += 1) {
    actions[index] = { ...actions[index]!, actionIndex: index };
  }
  const record = database.recordSyncBootstrapActivation({
    transactionId: input.bootstrapRunId,
    sourceSystem: 'hr',
    eventType: 'fixture-bootstrap-activated',
    sourceId: input.bootstrapRunId,
    payload: {
      bootstrapRunId: input.bootstrapRunId,
      internalIds: Object.fromEntries(internalIds),
    },
    actions,
  });
  return {
    ...activation,
    ...record,
  };
}

function insertPollingRun(
  database: DatabaseConnection,
  id: string,
  systemId: string,
  recordCount: number,
): void {
  database.prepare(`
    INSERT INTO polling_runs (
      id, system_id, entity_id, completed_at, record_count, status
    ) VALUES (?, ?, 'entity-employee', CURRENT_TIMESTAMP, ?, 'SUCCESS')
  `).run(id, systemId, recordCount);
}

function insertSnapshotLog(
  database: DatabaseConnection,
  pollingRunId: string,
  systemId: string,
  record: FixtureSnapshotRecord,
): void {
  const projection = {
    ...(record.employeeId === undefined
      ? {}
      : {
          employeeId: systemId === 'system-hr'
            ? record.employeeId.trim().toLowerCase()
            : record.employeeId,
        }),
    email: record.email,
    firstName: record.firstName,
    lastName: record.lastName,
    ...(record.department === undefined
      ? {}
      : { department: record.department }),
    ...(record.startDate === undefined
      ? {}
      : { startDate: record.startDate }),
  };
  database.prepare(`
    INSERT INTO sync_logs (
      id, system_id, entity_id, external_id, identifier, payload,
      identity_projection, transfer_projection, source_representation,
      observation_metadata, sync_run_id, polling_run_id,
      reconciliation_state
    ) VALUES (?, ?, 'entity-employee', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNMAPPED')
  `).run(
    randomUUID(),
    systemId,
    String(record.id),
    record.email,
    JSON.stringify(record),
    JSON.stringify(projection),
    JSON.stringify(projection),
    JSON.stringify(record),
    JSON.stringify({ observedAt: new Date().toISOString() }),
    randomUUID(),
    pollingRunId,
  );
}

function projectionsEqual(
  left: Readonly<Record<string, unknown>>,
  right: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (right === undefined) return false;
  const stable = (projection: Readonly<Record<string, unknown>>) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(projection)
          .map(([key, value]) => [
            key,
            key === 'employeeId' && typeof value === 'string'
              ? value.trim().toLowerCase()
              : value,
          ])
          .sort(([leftKey], [rightKey]) =>
            String(leftKey).localeCompare(String(rightKey)),
          ),
      ),
    );
  return stable(left) === stable(right);
}
