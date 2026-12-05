// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import {
  EntityPersistenceRegistry,
} from '../../src/contracts/entity-persistence.js';
import type {
  ActivateBootstrapReviewInput,
  SyncBootstrapActivationContribution,
  SyncBootstrapActivationResult,
  SyncBootstrapReport,
} from '../../src/contracts/sync-persistence.js';
import type { DatabaseConnection } from '../../src/persistence/database.js';
import {
  executeSyncPersistenceCommand,
} from '../../src/persistence/database.js';
import { fixtureEntityPersistence } from './fixture-persistence.js';

interface FixtureSnapshotRecord {
  id: string | number;
  recordKey?: string;
  firstName: string;
  lastName: string;
  email: string;
  department?: string;
  startDate?: string;
}

interface FixtureSnapshotSource {
  listRecords(): readonly FixtureSnapshotRecord[] |
    Promise<readonly FixtureSnapshotRecord[]>;
}

export interface RunFixtureBootstrapOptions {
  appDatabase: DatabaseConnection;
  sourceSnapshot: FixtureSnapshotSource;
  targetSnapshot: FixtureSnapshotSource;
  allowEmptySnapshot?: boolean;
}

export async function runFixtureBootstrap(
  options: RunFixtureBootstrapOptions,
): Promise<SyncBootstrapReport> {
  const database = options.appDatabase;
  const bootstrapRunId = randomUUID();
  const syncRunId = randomUUID();
  const sourcePollingRunId = randomUUID();
  const targetPollingRunId = randomUUID();
  const sourceRecords = [...await options.sourceSnapshot.listRecords()];
  const targetRecords = [...await options.targetSnapshot.listRecords()];
  if (
    sourceRecords.length === 0 ||
    (targetRecords.length === 0 && options.allowEmptySnapshot !== true)
  ) {
    throw new Error('Fixture snapshot cannot be empty');
  }
  const started = executeSyncPersistenceCommand(database.sync, {
    kind: 'BEGIN_BOOTSTRAP',
    bootstrapRunId,
    syncRunId,
    processName: 'fixture-source-target',
    sourceSystemId: 'system-origin',
    targetSystemId: 'system-destination',
    entityId: 'entity-profile',
  });
  insertPollingRun(
    database,
    sourcePollingRunId,
    'system-origin',
    sourceRecords.length,
  );
  insertPollingRun(
    database,
    targetPollingRunId,
    'system-destination',
    targetRecords.length,
  );
  for (const record of sourceRecords) {
    insertSnapshotLog(
      database,
      sourcePollingRunId,
      'system-origin',
      record,
    );
  }
  for (const record of targetRecords) {
    insertSnapshotLog(
      database,
      targetPollingRunId,
      'system-destination',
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
        systemId: 'system-origin',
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
      systemId: 'system-destination',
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
    sourceSystemId: 'system-origin',
    targetSystemId: 'system-destination',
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
  executeSyncPersistenceCommand(database.sync, {
    kind: 'COMPLETE_BOOTSTRAP',
    processName: report.processName,
    bootstrapRunId: report.bootstrapRunId,
    expectedRevision: started.revision,
    report,
  });
  return report;
}

export function activateFixtureBootstrap(
  database: DatabaseConnection,
  input: ActivateBootstrapReviewInput,
): SyncBootstrapActivationResult {
  const inspection = database.sync.inspectBootstrap({
    processName: 'fixture-source-target',
    bootstrapRunId: input.bootstrapRunId,
  });
  const result = executeSyncPersistenceCommand(database.sync, {
    kind: 'ACTIVATE_BOOTSTRAP',
    processName: 'fixture-source-target',
    bootstrapRunId: input.bootstrapRunId,
    expectedRevision: inspection.revision,
    expectedSourcePollingRunId: input.expectedSourcePollingRunId,
    expectedTargetPollingRunId: input.expectedTargetPollingRunId,
    reviewer: input.reviewer,
    reason: input.reason,
    maximumSnapshotAgeMs: input.maximumSnapshotAgeMs,
    ...(input.now === undefined ? {} : { now: input.now }),
  });
  if (
    result.phase !== 'SUCCESS' ||
    result.triggerId === undefined ||
    result.actionCount === undefined ||
    result.deliveryStatus === undefined ||
    result.sourceSnapshotId === undefined ||
    result.targetSnapshotId === undefined
  ) {
    throw new Error('Fixture Bootstrap activation did not complete');
  }
  return {
    bootstrapRunId: result.bootstrapRunId,
    status: 'SUCCESS',
    sourcePollingRunId: result.sourceSnapshotId,
    targetPollingRunId: result.targetSnapshotId,
    triggerId: result.triggerId,
    actionCount: result.actionCount,
    deliveryStatus: result.deliveryStatus,
  };
}

export function createFixtureBootstrapActivationContribution(
  database: DatabaseConnection,
): SyncBootstrapActivationContribution {
  return {
    processName: 'fixture-source-target',
    contribute: (plan, context) => createFixtureBootstrapEffects(
      database,
      plan,
      context,
    ),
  };
}

function createFixtureBootstrapEffects(
  database: DatabaseConnection,
  plan: Parameters<SyncBootstrapActivationContribution['contribute']>[0],
  context: Parameters<SyncBootstrapActivationContribution['contribute']>[1],
) {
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
      sourceSystem: 'origin',
      sourceExternalId: record.sourceSystemRecordId,
      recordKey: source.recordKey?.trim().toLowerCase(),
      identity: {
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
    const sourceLog = database.sync.listSyncLogsForPollingRun(
      record.sourcePollingRunId,
      plan.sourceSystemId,
      plan.entityId,
    ).find(({ external_id }) =>
      external_id === record.sourceSystemRecordId,
    );
    if (sourceLog === undefined) {
      throw new Error('Fixture source log was not found during activation');
    }
    executeSyncPersistenceCommand(database.sync, {
      kind: 'UPSERT_DESIRED_PROJECTION',
      entityId: plan.entityId,
      desired: {
        log: sourceLog,
        internalId,
        targetSystemId: plan.targetSystemId,
        projection: record.desiredProjection,
        sourcePresent: true,
        ...(record.deliveredProjection === undefined
          ? {}
          : { deliveredProjection: record.deliveredProjection }),
      },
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
      targetSystem: 'destination',
      transformedPayload: record.desiredProjection,
      operation: record.targetSystemRecordId === undefined
        ? 'destination.createProfile'
        : 'destination.updateProfile',
      ...(record.targetSystemRecordId === undefined
        ? {}
        : { targetId: record.targetSystemRecordId }),
      mappingIntent: {
        entityId: plan.entityId,
        internalId,
        targetSystem: 'destination',
        ...(record.targetSystemRecordId === undefined
          ? {}
          : { externalId: record.targetSystemRecordId }),
        sourceSystem: 'origin',
        sourceExternalId: record.sourceSystemRecordId,
        deliveredProjection: record.desiredProjection,
      },
    }];
  });
  for (let index = 0; index < actions.length; index += 1) {
    actions[index] = { ...actions[index]!, actionIndex: index };
  }
  return {
    sourceSystem: 'origin',
    eventType: 'fixture-bootstrap-activated',
    sourceId: context.bootstrapRunId,
    payload: {
      bootstrapRunId: context.bootstrapRunId,
      internalIds: Object.fromEntries(internalIds),
    },
    actions,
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
    ) VALUES (?, ?, 'entity-profile', CURRENT_TIMESTAMP, ?, 'SUCCESS')
  `).run(id, systemId, recordCount);
}

function insertSnapshotLog(
  database: DatabaseConnection,
  pollingRunId: string,
  systemId: string,
  record: FixtureSnapshotRecord,
): void {
  const projection = {
    ...(record.recordKey === undefined
      ? {}
      : {
          recordKey: systemId === 'system-origin'
            ? record.recordKey.trim().toLowerCase()
            : record.recordKey,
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
    ) VALUES (?, ?, 'entity-profile', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'UNMAPPED')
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
            key === 'recordKey' && typeof value === 'string'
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
