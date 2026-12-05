// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  SyncBootstrapActivationAction,
  SyncBootstrapActivationRecord,
} from '@niceandjunky/bridgekit-engine';
import {
  defineSyncPersistenceContribution,
} from '@niceandjunky/bridgekit-engine';
import type {
  HostProcessContribution,
} from '@niceandjunky/bridgekit-engine';
import type {
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionTrigger,
} from '@niceandjunky/bridgekit-engine';
import {
  toLearningEmployeeCreatePayload,
  toLearningEmployeeUpdatePayload,
} from '../entities/employee.js';
import type {
  PersistedSyncLog,
  SyncPersistenceContribution,
  DatabaseConnection,
  SyncPersistenceAbsentProjectionsResult,
  SyncPersistenceDesireObservationResult,
  SyncPersistenceContributionEffect,
  SyncPersistenceContributionEffectResult,
  MarkSyncLogsStateCommand,
} from '@niceandjunky/bridgekit-engine';
import {
  pollHrEmployees,
  type HrEmployeeSource,
} from '../../hr/sync/employee-polling.js';
import type {
  EmployeeSnapshotPersistence,
} from '../../app/sync/employee-snapshot.js';
import type {
} from '../../app/entities/employee-reconciliation.js';
import {
  EntityPersistenceRegistry,
  type EntityPersistenceDatabase,
} from '@niceandjunky/bridgekit-engine';
import {
  deriveEmployeeMatchingRules,
  getFullMatchAlternatives,
  matchRecords,
  normaliseIdentityValue,
} from '../../app/entities/employee.js';
import {
  personEmployeeEntityPersistence,
  type EmployeeRepository,
  updateCanonicalEmployeeProjection,
} from '../../app/entity-persistence.js';
import type {
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import type {
  SyncClaimProcessResult,
  SyncRunClaim,
} from '@niceandjunky/bridgekit-engine';
import {
  parseObservationMetadata,
  sourceVersionFromObservation,
} from '@niceandjunky/bridgekit-engine';
import {
  SqliteHrEmployeeSnapshotSource,
} from '../../../drivers/sqlite/hr-employee-snapshot-source.js';
import {
  hrManagerSystemRecordIdSchema,
} from '../../hr/entities/employee.js';
const materializationSchema = z.object({
  id: z.number().int().positive(),
  employeeId: z.string().trim().min(1).optional(),
  firstName: z.string().trim().min(1).optional(),
  lastName: z.string().trim().min(1).optional(),
  email: z.email().optional(),
  managerId: hrManagerSystemRecordIdSchema,
}).passthrough();

const targetRequiredEmployeeSchema = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z.email(),
}).passthrough();

const hrEmployeeSyncContributionInputSchema = z.object({
  processName: z.string().min(1),
  transactionId: z.string().min(1),
  syncRunId: z.string().min(1),
  pollingRunId: z.string().min(1),
  pollingRecordCount: z.number().int().nonnegative(),
  createTrigger: z.boolean(),
});
const hrEmployeeSyncContributionOutcomeSchema = z.object({
  state: z.enum(['COMPLETE', 'PARTIAL']),
  invariant: z.object({
    recordCount: z.number().int().nonnegative(),
    reviewCount: z.number().int().nonnegative(),
    transactionId: z.string().min(1),
  }).strict(),
  effects: z.object({
    recordSyncProcess: z.object({
      transactionId: z.string().min(1),
      sourceSystem: z.string().min(1),
      eventType: z.string().min(1),
      sourceId: z.string().min(1),
      payload: z.unknown(),
      createTrigger: z.boolean(),
    }).strict(),
  }).strict(),
}).strict();
type HrEmployeeSyncContributionInvariant = z.infer<
  typeof hrEmployeeSyncContributionOutcomeSchema
>['invariant'];
export function parseHrEmployeeSyncSource(
  source: unknown,
): z.infer<typeof materializationSchema> {
  return materializationSchema.parse(source);
}

export interface HrEmployeeSyncAction {
  action: SyncBootstrapActivationAction;
  sourceSystemRecordId: string;
}

export interface RunHrEmployeeSyncOptions {
  appDatabase: EmployeeSyncPersistence;
  hrEmployeeSource: HrEmployeeSource;
  processName?: string;
  syncRunId?: string;
  triggerId?: string;
  allowEmptySnapshot?: boolean;
}

export interface EmployeeSyncPersistence
  extends
    EmployeeSnapshotPersistence,
    EntityPersistenceDatabase {}

export interface HrEmployeeSyncResult {
  syncRunId: string;
  pollingRunId: string;
  transactionId: string;
  recordCount: number;
  reviewCount: number;
  status: 'COMPLETE' | 'PARTIAL';
}

export async function processSyncClaim(
  database: EmployeeSyncPersistence,
  connections: SystemConnections,
  claim: SyncRunClaim,
  signal: AbortSignal,
): Promise<SyncClaimProcessResult> {
  const connection = connections.hr;
  if (connection === undefined) {
    throw new Error('hr-employees-learning requires an HR connection');
  }
  if (connection.type !== 'sqlite') {
    throw new Error(
      'hr-employees-learning normal reconciliation requires a sqlite HR source',
    );
  }
  signal.throwIfAborted();
  const result = await runHrEmployeeSync({
    appDatabase: database,
    hrEmployeeSource: new SqliteHrEmployeeSnapshotSource(
      connection.connectionString,
    ),
    syncRunId: claim.id,
    triggerId: claim.triggerId,
    processName: claim.processName,
  });
  signal.throwIfAborted();
  return {
    pollingRunId: result.pollingRunId,
    reconciliation: {
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      entityId: 'entity-employee',
      matchedCount: Math.max(result.recordCount - result.reviewCount, 0),
      unmappedCount: 0,
      pendingManualReviewCount: result.reviewCount,
      status: result.status === 'COMPLETE' ? 'SUCCESS' : 'PARTIAL',
      policySatisfied: result.reviewCount === 0,
    },
  };
}

export const processHrEmployeeSyncClaim = processSyncClaim;

export async function runHrEmployeeSync(
  options: RunHrEmployeeSyncOptions,
): Promise<HrEmployeeSyncResult> {
  const database = options.appDatabase;
  const syncRunId = options.syncRunId ?? randomUUID();
  const transactionId = options.triggerId ?? randomUUID();
  const polling = await pollHrEmployees({
    appDatabase: database,
    hrEmployeeSource: options.hrEmployeeSource,
    syncRunId,
    allowEmptySnapshot: options.allowEmptySnapshot,
    preserveMappings: true,
  });
  const aggregate = database.sync.applyContribution<
    z.infer<typeof hrEmployeeSyncContributionInputSchema>,
    HrEmployeeSyncContributionInvariant
  >(
    'APPLY_SYNC_PROCESS_CONTRIBUTION',
    'hr-employees-learning-process',
    transactionId,
    {
      processName: options.processName ?? 'hr-employees-learning',
      transactionId,
      syncRunId,
      pollingRunId: polling.pollingRunId,
      pollingRecordCount: polling.recordCount,
      createTrigger: options.triggerId === undefined,
    },
  );


  return {
    syncRunId,
    pollingRunId: polling.pollingRunId,
    transactionId,
    recordCount: polling.recordCount,
    reviewCount: aggregate.invariant.reviewCount,
    status: aggregate.state === 'COMPLETE' ? 'COMPLETE' : 'PARTIAL',
  };
}

export function createHrEmployeeSyncContribution(
  databaseConnection: DatabaseConnection,
): SyncPersistenceContribution<
  z.infer<typeof hrEmployeeSyncContributionInputSchema>
> {
  const database = databaseConnection as EmployeeSyncPersistence;
  return defineSyncPersistenceContribution({
    kind: 'APPLY_SYNC_PROCESS_CONTRIBUTION',
    name: 'hr-employees-learning-process',
    inputSchema: hrEmployeeSyncContributionInputSchema,
    outcomeSchema: hrEmployeeSyncContributionOutcomeSchema,
    verify: (input, outcome) => {
      const effect = outcome.effects?.recordSyncProcess;
      const processPayload = effect?.payload;
      if (
        outcome.invariant.transactionId !== input.transactionId ||
        effect?.transactionId !== input.transactionId ||
        typeof processPayload !== 'object' ||
        processPayload === null ||
        !('processName' in processPayload) ||
        processPayload.processName !== input.processName ||
        effect.sourceSystem !== 'hr' ||
        effect.sourceId !== input.syncRunId ||
        outcome.invariant.recordCount !== input.pollingRecordCount
      ) {
        throw new Error(
          'HR Employee Sync contribution persisted mismatched invariants',
        );
      }
    },
    contribute: function* (input) {
    const sourceLogs = database.sync.listSyncLogsForPollingRun(
      input.pollingRunId,
      'system-hr',
      'entity-employee',
    );
    const targetLogs = database.sync.listLatestSyncLogs(
      'system-learning',
      'entity-employee',
    );
    const matchingRules = deriveEmployeeMatchingRules();
    const entityPersistence = new EntityPersistenceRegistry(
      personEmployeeEntityPersistence,
    );
    const employeeRepository =
      entityPersistence.getRepository<EmployeeRepository>(
        'EmployeeRepository',
      );
    const actionSourceLogs = new Map<string, (typeof sourceLogs)[number]>();
    const sourceRecordIds = new Set(
      sourceLogs.map(({ external_id }) => external_id),
    );
    const supersededSourceExternalIds = new Set<string>();
    const acceptedDesireGenerations = new Map<string, number>();
    const managerRecords = sourceLogs.map((log) => ({
      log,
      sourceSystemRecordId: log.external_id,
      desiredProjection: JSON.parse(log.transfer_projection) as Record<
        string,
        unknown
      >,
    }));
    const orderedSourceLogs = orderManagerRecords(
      managerRecords,
      new Map(managerRecords.map((record) => [
        record.sourceSystemRecordId,
        record,
      ])),
    ).map(({ log }) => log);
    let reviewCount = 0;
    const duplicateSourceLogIds = findDuplicateSyncLogIds(
      sourceLogs,
      matchingRules,
    );
    const duplicateTargetLogIds = findDuplicateSyncLogIds(
      targetLogs,
      matchingRules,
    );
    const records: Array<
      SyncBootstrapActivationRecord & {
        sourcePresent?: boolean;
        targetNeedsActivation?: boolean;
      }
    > = [];
    const internalIds = new Map<string, string>();
    for (const sourceLog of orderedSourceLogs) {
      const sourcePayloadProjection = JSON.parse(
        sourceLog.transfer_projection,
      ) as Record<string, unknown>;
      const observationMetadata = parseObservationMetadata(
        sourceLog.observation_metadata,
      );
      const sourceVersion = sourceVersionFromObservation(observationMetadata);
      const { desireObservation: observation } = (yield {
        kind: 'RECORD_DESIRE_OBSERVATION',
        observation: {
          entityId: 'entity-employee',
          sourceSystemId: 'system-hr',
          sourceExternalId: sourceLog.external_id,
          targetSystemId: 'system-learning',
          ...(sourceVersion === undefined ? {} : { sourceVersion }),
          observedAt:
            typeof observationMetadata?.observedAt === 'string'
              ? observationMetadata.observedAt
              : new Date().toISOString(),
          completeSnapshot: true,
          desiredSignature: JSON.stringify({
            sourcePresent: true,
            projection: sourcePayloadProjection,
          }),
        },
      }) as SyncPersistenceDesireObservationResult;
      if (!observation.accepted) continue;
      acceptedDesireGenerations.set(
        sourceLog.external_id,
        observation.generation,
      );
      if (observation.superseded) {
        supersededSourceExternalIds.add(sourceLog.external_id);
      }
      const sourcePayload = JSON.parse(
        sourceLog.payload,
      ) as Record<string, unknown>;
      const managerSourceRecordId = normaliseManagerSourceRecordId(
        sourcePayload.managerId,
      );
      if (
        managerSourceRecordId !== undefined &&
        !sourceRecordIds.has(managerSourceRecordId)
      ) {
        reviewCount += 1;
        yield* materializeReviewIdentity(
          database,
          entityPersistence,
          sourceLog,
          sourcePayload,
          [],
        );
        yield markSyncLogsState(
          [sourceLog],
          'PENDING_MANUAL_REVIEW',
        );
        continue;
      }
      if (managerSourceRecordId !== undefined) {
        const managerLog = sourceLogs.find(
          ({ external_id }) => external_id === managerSourceRecordId,
        );
        if (
          managerLog !== undefined &&
          database.sync.findReconciliationIdentity(
            'entity-employee',
            managerLog,
            'MAPPED',
          ) === undefined
        ) {
          reviewCount += 1;
          yield* materializeReviewIdentity(
            database,
            entityPersistence,
            sourceLog,
            sourcePayload,
            [],
          );
          yield markSyncLogsState(
            [sourceLog],
            'PENDING_MANUAL_REVIEW',
          );
          continue;
        }
      }
      let sourceIdentity = database.sync.findReconciliationIdentity(
        'entity-employee',
        sourceLog,
        'MAPPED',
      );
      if (sourceIdentity === undefined) {
        const archivedIdentity = database.sync.findReconciliationIdentity(
          'entity-employee',
          sourceLog,
          'ARCHIVED',
        );
        if (archivedIdentity !== undefined) {
          employeeRepository.reactivateEmployeeIdentity(
            database,
            archivedIdentity,
          );
          yield {
            kind: 'REPLACE_RECONCILIATION_MAPPING',
            entityId: 'entity-employee',
            log: sourceLog,
            internalId: archivedIdentity,
          };
          sourceIdentity = archivedIdentity;
        }
      }
      const matches = targetLogs.flatMap((candidate) => {
        const state = matchRecords(
          sourcePayload,
          JSON.parse(candidate.payload) as Record<string, unknown>,
          matchingRules,
        );
        return state === 'UNMAPPED'
          ? []
          : [{ log: candidate, state }];
      });
      let targetLog: typeof targetLogs[number] | undefined;
      let targetNeedsActivation = false;
      let internalId = sourceIdentity;
      if (internalId !== undefined) {
        targetLog = targetLogs.find((candidate) =>
          database.sync.findReconciliationIdentity(
            'entity-employee',
            candidate,
            'MAPPED',
          ) === internalId,
        );
        if (targetLog === undefined) {
          const archivedTarget = targetLogs.find((candidate) =>
            database.sync.findReconciliationIdentity(
              'entity-employee',
              candidate,
              'ARCHIVED',
            ) === internalId,
          );
          if (archivedTarget !== undefined) {
            yield {
              kind: 'REPLACE_RECONCILIATION_MAPPING',
              entityId: 'entity-employee',
              log: archivedTarget,
              internalId,
            };
            targetLog = archivedTarget;
            yield markSyncLogsState(
              [sourceLog, archivedTarget],
              'MAPPED',
            );
            targetNeedsActivation = true;
          }
        }
        const mappedTargetState = database.sync.getMappedTargetState(
          'entity-employee',
          internalId,
          'system-learning',
        );
        if (mappedTargetState === undefined) {
          const targetLogId = targetLog?.id;
          const competingMatches = targetLogId === undefined
            ? []
            : matches.filter(({ log }) => log.id !== targetLogId);
          if (competingMatches.length > 0) {
            reviewCount += 1;
            yield* materializeReviewIdentity(
              database,
              entityPersistence,
              sourceLog,
              sourcePayload,
              competingMatches.map(({ log }) => log),
            );
            yield markSyncLogsState(
              competingMatches.map(({ log }) => log),
              'PENDING_MANUAL_REVIEW',
            );
            continue;
          }
          if (
            targetLog === undefined &&
            matches.length === 1 &&
            matches[0]?.state === 'MAPPED'
          ) {
            const candidateIdentity = database.sync.findReconciliationIdentity(
              'entity-employee',
              matches[0].log,
              'MAPPED',
            );
            if (candidateIdentity === undefined) {
              targetLog = matches[0].log;
              yield {
                kind: 'REPLACE_MAPPING',
                entityId: 'entity-employee',
                internalId,
                systemId: 'system-learning',
                externalId: targetLog.external_id,
              };
            }
          }
          if (targetLog === undefined) {
            if (
              matches.length === 0 &&
              !supersededSourceExternalIds.has(sourceLog.external_id)
            ) {
              reviewCount += 1;
              yield* materializeReviewIdentity(
                database,
                entityPersistence,
                sourceLog,
                sourcePayload,
                [],
              );
              yield markSyncLogsState(
                [sourceLog],
                'PENDING_MANUAL_REVIEW',
              );
              continue;
            }
            if (matches.length > 0) {
              reviewCount += 1;
              yield* materializeReviewIdentity(
                database,
                entityPersistence,
                sourceLog,
                sourcePayload,
                matches.map(({ log }) => log),
              );
              yield markSyncLogsState(
                [sourceLog, ...matches.map(({ log }) => log)],
                'PENDING_MANUAL_REVIEW',
              );
              continue;
            }
          }
        }
      } else if (
        duplicateSourceLogIds.has(sourceLog.id) ||
        matches.length > 1 ||
        matches.some(({ log }) => duplicateTargetLogIds.has(log.id)) ||
        matches.some(({ state }) => state !== 'MAPPED') ||
        !targetRequiredEmployeeSchema.safeParse(sourcePayload).success
      ) {
        reviewCount += 1;
        internalId = yield* materializeReviewIdentity(
          database,
          entityPersistence,
          sourceLog,
          sourcePayload,
          matches.map(({ log }) => log),
        );
        yield markSyncLogsState(
          [sourceLog, ...matches.map(({ log }) => log)],
          'PENDING_MANUAL_REVIEW',
        );
        continue;
      } else if (matches.length === 1 && matches[0]?.state === 'MAPPED') {
        targetLog = matches[0].log;
        internalId = database.sync.findReconciliationIdentity(
          'entity-employee',
          targetLog,
          'MAPPED',
        ) ?? entityPersistence.materialize(
          database as unknown as EntityPersistenceDatabase,
          {
            entityId: 'entity-employee',
            sourceSystem: 'hr',
            sourceExternalId: sourceLog.external_id,
            employeeId: sourcePayload.employeeId,
            person: {
              firstName: sourcePayload.firstName,
              lastName: sourcePayload.lastName,
              email: sourcePayload.email,
            },
          },
        ).internalId;
        yield {
          kind: 'REPLACE_MAPPING',
          entityId: 'entity-employee',
          internalId,
          systemId: 'system-learning',
          externalId: targetLog.external_id,
        };
        yield {
          kind: 'REPLACE_MAPPING',
          entityId: 'entity-employee',
          internalId,
          systemId: 'system-hr',
          externalId: sourceLog.external_id,
        };
        yield markSyncLogsState(
          [sourceLog, targetLog],
          'MAPPED',
        );
      } else if (targetRequiredEmployeeSchema.safeParse(sourcePayload).success) {
        internalId = entityPersistence.materialize(
          database as unknown as EntityPersistenceDatabase,
          {
            entityId: 'entity-employee',
            sourceSystem: 'hr',
            sourceExternalId: sourceLog.external_id,
            employeeId: sourcePayload.employeeId,
            person: {
              firstName: sourcePayload.firstName,
              lastName: sourcePayload.lastName,
              email: sourcePayload.email,
            },
          },
        ).internalId;
        yield {
          kind: 'REPLACE_MAPPING',
          entityId: 'entity-employee',
          internalId,
          systemId: 'system-hr',
          externalId: sourceLog.external_id,
        };
        yield markSyncLogsState(
          [sourceLog],
          'MAPPED',
        );
      }
      if (internalId === undefined) continue;
      if (
        !targetRequiredEmployeeSchema.safeParse(sourcePayload).success
      ) {
        reviewCount += 1;
        yield* materializeReviewIdentity(
          database,
          entityPersistence,
          sourceLog,
          sourcePayload,
          targetLog === undefined ? [] : [targetLog],
        );
        yield markSyncLogsState(
          targetLog === undefined ? [sourceLog] : [sourceLog, targetLog],
          'PENDING_MANUAL_REVIEW',
        );
        continue;
      }
      updateCanonicalEmployeeProjection(
        database as unknown as EntityPersistenceDatabase,
        internalId,
        JSON.parse(sourceLog.transfer_projection) as Record<string, unknown>,
      );
      internalIds.set(sourceLog.external_id, internalId);
      actionSourceLogs.set(sourceLog.external_id, sourceLog);
      const mappedTargetState = database.sync.getMappedTargetState(
        'entity-employee',
        internalId,
        'system-learning',
      );
      records.push({
        sourceSystemRecordId: sourceLog.external_id,
        sourcePayload,
        desiredProjection: JSON.parse(
          sourceLog.transfer_projection,
        ) as Record<string, unknown>,
        ...(mappedTargetState === undefined && targetLog === undefined
          ? {}
          : {
              targetSystemRecordId:
                mappedTargetState?.externalId ?? targetLog!.external_id,
              deliveredProjection:
                mappedTargetState?.deliveredProjection
                ?? (targetLog === undefined
                  ? undefined
                  : JSON.parse(
                      targetLog.transfer_projection,
                    ) as Record<string, unknown>),
            }),
        sourcePollingRunId: sourceLog.polling_run_id,
        targetPollingRunId: targetLog?.polling_run_id ?? '',
        ...(targetNeedsActivation ? { targetNeedsActivation } : {}),
      });
    }
    for (const record of records) {
      const internalId = internalIds.get(record.sourceSystemRecordId);
      if (internalId === undefined) continue;
      const sourceLog = actionSourceLogs.get(record.sourceSystemRecordId);
      if (sourceLog === undefined) continue;
      yield {
        kind: 'UPSERT_DESIRED_PROJECTION',
        entityId: 'entity-employee',
        desired: {
          log: sourceLog,
          internalId,
          targetSystemId: 'system-learning',
          projection: record.desiredProjection,
          deliveredProjection: record.deliveredProjection,
          sourcePresent: true,
          desireGeneration: acceptedDesireGenerations.get(
            record.sourceSystemRecordId,
          ),
        },
      };
    }
    const { absences } = (yield {
      kind: 'MARK_DESIRED_PROJECTIONS_ABSENT',
      entityId: 'entity-employee',
      sourceSystemId: 'system-hr',
      targetSystemId: 'system-learning',
      pollingRunId: input.pollingRunId,
      presentExternalIds: sourceLogs.map(({ external_id }) => external_id),
    }) as SyncPersistenceAbsentProjectionsResult;
    for (const absence of absences) {
      if (absence.targetExternalId === undefined) {
        employeeRepository.finalizeEmployeeAbsence(database, {
          ...absence,
          targetExternalId: '',
        });
        continue;
      }
      const { desireObservation: observation } = (yield {
        kind: 'RECORD_DESIRE_OBSERVATION',
        observation: {
          entityId: 'entity-employee',
          internalId: absence.internalId,
          sourceSystemId: 'system-hr',
          sourceExternalId: absence.sourceExternalId,
          targetSystemId: 'system-learning',
          observedAt: new Date().toISOString(),
          completeSnapshot: true,
          desiredSignature: JSON.stringify({
            sourcePresent: false,
            projection: {},
          }),
        },
      }) as SyncPersistenceDesireObservationResult;
      if (!observation.accepted) continue;
      internalIds.set(absence.sourceExternalId, absence.internalId);
      records.push({
        sourceSystemRecordId: absence.sourceExternalId,
        sourcePayload: {},
        desiredProjection: {},
        targetSystemRecordId: absence.targetExternalId,
        deliveredProjection: undefined,
        sourcePollingRunId: input.pollingRunId,
        targetPollingRunId: '',
        sourcePresent: false,
      });
    }

    return {
      state: reviewCount === 0 ? 'COMPLETE' : 'PARTIAL',
      invariant: {
        recordCount: input.pollingRecordCount,
        reviewCount,
        transactionId: input.transactionId,
      },
      effects: {
        recordSyncProcess: {
          transactionId: input.transactionId,
          sourceSystem: 'hr',
          eventType: 'sync-schedule',
          sourceId: input.syncRunId,
          payload: {
            processName: input.processName,
            syncRunId: input.syncRunId,
            status: reviewCount === 0 ? 'COMPLETE' : 'PARTIAL',
            recordCount: input.pollingRecordCount,
            reviewCount,
            records,
            internalIds: Object.fromEntries(internalIds),
          },
          createTrigger: input.createTrigger,
        },
      },
    };
    },
  });
}

function findDuplicateSyncLogIds(
  logs: readonly PersistedSyncLog[],
  matchingRules: ReturnType<typeof deriveEmployeeMatchingRules>,
): ReadonlySet<string> {
  const duplicates = new Set<string>();
  const records = logs.map((log) => ({
    log,
    payload: JSON.parse(log.payload) as Record<string, unknown>,
  }));
  for (const alternative of getFullMatchAlternatives(matchingRules)) {
    const buckets = new Map<string, string[]>();
    for (const record of records) {
      const values = alternative.map((field) =>
        normaliseIdentityValue(
          record.payload[field],
          matchingRules.normalisation?.[field],
        ),
      );
      if (values.some((value) => value === undefined)) continue;
      const key = JSON.stringify(values);
      const ids = buckets.get(key) ?? [];
      ids.push(record.log.id);
      buckets.set(key, ids);
    }
    for (const ids of buckets.values()) {
      if (ids.length > 1) {
        for (const id of ids) duplicates.add(id);
      }
    }
  }
  return duplicates;
}

function* materializeReviewIdentity(
  database: EmployeeSyncPersistence,
  persistence: EntityPersistenceRegistry,
  sourceLog: PersistedSyncLog,
  sourcePayload: Record<string, unknown>,
  targetLogs: readonly PersistedSyncLog[],
): Generator<
  SyncPersistenceContributionEffect,
  string,
  SyncPersistenceContributionEffectResult
> {
  const existingIdentity =
    database.sync.findReconciliationIdentity(
      'entity-employee',
      sourceLog,
      'ACTIVE',
    ) ??
    targetLogs
      .map((targetLog) =>
        database.sync.findReconciliationIdentity(
          'entity-employee',
          targetLog,
          'MAPPED',
        ),
      )
      .find((identity) => identity !== undefined);
  const internalId = existingIdentity ?? persistence.materialize(
    database as unknown as EntityPersistenceDatabase,
    {
      entityId: 'entity-employee',
      sourceSystem: 'hr',
      sourceExternalId: sourceLog.external_id,
      employeeId: sourcePayload.employeeId,
      person: {
        firstName: sourcePayload.firstName,
        lastName: sourcePayload.lastName,
        email: sourcePayload.email,
      },
    },
  ).internalId;
  yield {
    kind: 'UPSERT_RECONCILIATION_MAPPING',
    entityId: 'entity-employee',
    mapping: {
      log: sourceLog,
      internalId,
      state: 'PENDING_MANUAL_REVIEW',
    },
  };
  for (const targetLog of targetLogs) {
    yield {
      kind: 'UPSERT_RECONCILIATION_MAPPING',
      entityId: 'entity-employee',
      mapping: {
        log: targetLog,
        internalId,
        state: 'PENDING_MANUAL_REVIEW',
      },
    };
  }
  return internalId;
}

function markSyncLogsState(
  logs: readonly PersistedSyncLog[],
  state: 'MAPPED' | 'PENDING_MANUAL_REVIEW' | 'UNMAPPED',
): MarkSyncLogsStateCommand {
  return {
    kind: 'MARK_SYNC_LOGS_STATE',
    logs,
    state,
  };
}

const activationRecordSchema = z.object({
  sourceSystemRecordId: z.string().min(1),
  sourcePayload: z.record(z.string(), z.unknown()),
  desiredProjection: z.record(z.string(), z.unknown()),
  targetSystemRecordId: z.string().min(1).optional(),
  deliveredProjection: z.record(z.string(), z.unknown()).optional(),
  sourcePollingRunId: z.string().min(1),
  targetPollingRunId: z.string(),
  sourcePresent: z.boolean().optional(),
  targetNeedsActivation: z.boolean().optional(),
});
const activationPayloadSchema = z.object({
  records: z.array(activationRecordSchema),
  internalIds: z.record(z.string(), z.string().min(1)),
});

class HrEmployeeSyncToLearningAdapter
  implements ProcessReaction<z.infer<typeof activationPayloadSchema>> {
  public readonly name = 'hr-employee-sync-to-learning';
  public readonly targetSystem = 'learning';

  public prepare(
    trigger: ProcessReactionTrigger,
    _context: ProcessReactionContext,
  ): z.infer<typeof activationPayloadSchema> {
    return activationPayloadSchema.parse(trigger.payload);
  }

  public transform(
    _trigger: ProcessReactionTrigger,
    prepared: z.infer<typeof activationPayloadSchema>,
    _context: ProcessReactionContext,
  ): unknown {
    return createHrEmployeeSyncActions(
      prepared.records,
      new Map(Object.entries(prepared.internalIds)),
    ).map(({
      action: {
        actionIndex: _actionIndex,
        transformedPayload,
        ...action
      },
    }) => ({
      ...action,
      payload: transformedPayload,
    }));
  }
}

export function createHrEmployeeSyncToLearningProcess():
  HostProcessContribution {
  return createHrEmployeeSyncProcess(
    'hr-employee-sync-to-learning',
    'employee-bootstrap-activated',
  );
}

export function createScheduledHrEmployeeSyncToLearningProcess():
  HostProcessContribution {
  return createHrEmployeeSyncProcess(
    'scheduled-hr-employee-sync-to-learning',
    'sync-schedule',
  );
}

function createHrEmployeeSyncProcess(
  name: string,
  event: string,
): HostProcessContribution {
  return {
    name,
    sourceSystem: 'hr',
    event,
    targetSystem: 'learning',
    entity: 'Employee',
    process: new HrEmployeeSyncToLearningAdapter(),
  };
}

export function createHrEmployeeSyncActions(
  records: ReadonlyArray<
    SyncBootstrapActivationRecord & {
      sourcePresent?: boolean;
      targetNeedsActivation?: boolean;
    }
  >,
  internalIds: ReadonlyMap<string, string>,
): HrEmployeeSyncAction[] {
  const recordsBySourceId = new Map(
    records.map((record) => [record.sourceSystemRecordId, record]),
  );
  const targetIdsBySource = new Map(
    records.flatMap((record) =>
      record.targetSystemRecordId === undefined
        ? []
        : [[record.sourceSystemRecordId, record.targetSystemRecordId]]
    ),
  );
  const actions: HrEmployeeSyncAction[] = [];
  const actionIndexesBySource = new Map<string, number>();
  for (const record of orderManagerRecords(records, recordsBySourceId)) {
    const internalId = internalIds.get(record.sourceSystemRecordId);
    if (internalId === undefined) {
      throw new Error(
        `No canonical identity resolved for HR record ` +
          record.sourceSystemRecordId,
      );
    }
    if (record.sourcePresent === false) {
      if (record.targetSystemRecordId === undefined) continue;
      actions.push({
        sourceSystemRecordId: record.sourceSystemRecordId,
        action: {
          actionIndex: actions.length,
          targetSystem: 'learning',
          transformedPayload: {},
          operation: 'learning.deactivateEmployee',
          targetId: record.targetSystemRecordId,
          mappingIntent: {
            entityId: 'entity-employee',
            internalId,
            targetSystem: 'learning',
            externalId: record.targetSystemRecordId,
            sourceSystem: 'hr',
            sourceExternalId: record.sourceSystemRecordId,
          },
        },
      });
      continue;
    }
    const employee = parseHrEmployeeSyncSource(record.sourcePayload);
    const desiredProjection = projectForDelivery(
      record.desiredProjection,
      targetIdsBySource,
    );
    const managerId = typeof desiredProjection.managerId === 'string'
      ? desiredProjection.managerId
      : undefined;
    const managerSourceRecordId = normaliseManagerSourceRecordId(
      record.desiredProjection.managerId,
    );
    const managerRecord = managerSourceRecordId === undefined
      ? undefined
      : recordsBySourceId.get(managerSourceRecordId);
    const managerActionIndex = managerSourceRecordId === undefined
      ? undefined
      : actionIndexesBySource.get(managerSourceRecordId);
    const managerInternalId = managerRecord === undefined
      ? undefined
      : internalIds.get(managerRecord.sourceSystemRecordId);
    const relationshipIntents =
      managerActionIndex === undefined || managerInternalId === undefined
        ? undefined
        : [{
            field: 'managerId',
            entityId: 'entity-employee',
            internalId: managerInternalId,
          }];
    const deliveredManagerId =
      cleanProjection(record.deliveredProjection ?? {}).managerId;
    const managerChanged = managerId !== undefined
      ? deliveredManagerId !== managerId
      : deliveredManagerId !== undefined || relationshipIntents !== undefined;
    if (
      record.targetSystemRecordId !== undefined &&
      record.targetNeedsActivation !== true &&
      projectionsEqual(
        desiredProjection,
        record.deliveredProjection,
      )
    ) {
      continue;
    }
    const payload = record.targetSystemRecordId === undefined
      ? toLearningEmployeeCreatePayload({
          systemRecordId: employee.id,
          employeeId: employee.employeeId,
          firstName: employee.firstName,
          lastName: employee.lastName,
          email: employee.email,
          department: typeof record.desiredProjection.department === 'string'
            ? record.desiredProjection.department
            : undefined,
          startDate: typeof record.desiredProjection.startDate === 'string'
            ? record.desiredProjection.startDate
            : undefined,
        }, managerId)
      : toLearningEmployeeUpdatePayload({
          systemRecordId: employee.id,
          ...employeeUpdateProjection(
            desiredProjection,
            record.deliveredProjection,
          ),
        }, managerChanged ? (managerId ?? null) : undefined,
        record.targetNeedsActivation);
    actions.push({
      sourceSystemRecordId: record.sourceSystemRecordId,
      action: {
        actionIndex: actions.length,
        targetSystem: 'learning',
        transformedPayload: payload,
        operation: record.targetSystemRecordId === undefined
          ? 'learning.createEmployee'
          : 'learning.updateEmployee',
        ...(record.targetSystemRecordId === undefined
          ? {}
          : { targetId: record.targetSystemRecordId }),
        mappingIntent: {
          entityId: 'entity-employee',
          internalId,
          targetSystem: 'learning',
          ...(record.targetSystemRecordId === undefined
            ? {}
            : { externalId: record.targetSystemRecordId }),
          sourceSystem: 'hr',
          sourceExternalId: record.sourceSystemRecordId,
          deliveredProjection: desiredProjection,
          ...(relationshipIntents === undefined
            ? {}
            : { relationshipIntents }),
        },
        ...(managerActionIndex === undefined
          ? {}
          : { dependencyActionIndexes: [managerActionIndex] }),
      } satisfies SyncBootstrapActivationAction,
    });
    actionIndexesBySource.set(record.sourceSystemRecordId, actions.length - 1);
  }
  return actions;
}

function orderManagerRecords<T extends {
  sourceSystemRecordId: string;
  desiredProjection: Record<string, unknown>;
}>(
  records: readonly T[],
  recordsBySourceId: ReadonlyMap<string, T>,
): T[] {
  const ordered: T[] = [];
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (record: T): void => {
    if (visited.has(record.sourceSystemRecordId)) return;
    if (visiting.has(record.sourceSystemRecordId)) {
      throw new Error('Employee manager relationships must be acyclic');
    }
    visiting.add(record.sourceSystemRecordId);
    const managerId = normaliseManagerSourceRecordId(
      record.desiredProjection.managerId,
    );
    if (managerId !== undefined) {
      const manager = recordsBySourceId.get(managerId);
      if (manager !== undefined) visit(manager);
    }
    visiting.delete(record.sourceSystemRecordId);
    visited.add(record.sourceSystemRecordId);
    ordered.push(record);
  };
  for (const record of records) visit(record);
  return ordered;
}

function projectForDelivery(
  projection: Record<string, unknown>,
  targetIdsBySource: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const managerSourceRecordId = normaliseManagerSourceRecordId(
    projection.managerId,
  );
  const managerTargetId = managerSourceRecordId === undefined
    ? undefined
    : targetIdsBySource.get(managerSourceRecordId);
  const { managerId: _managerId, ...projected } = projection;
  return {
    ...projected,
    ...(managerTargetId === undefined
      ? {}
      : { managerId: managerTargetId }),
  };
}

function normaliseManagerSourceRecordId(
  value: unknown,
): string | undefined {
  if (
    value === undefined ||
    value === null ||
    (typeof value === 'string' && value.trim() === '')
  ) {
    return undefined;
  }
  return String(value);
}

function employeeUpdateProjection(
  desired: Record<string, unknown>,
  delivered: Record<string, unknown> | undefined,
): Record<string, string> {
  const previous = cleanProjection(delivered ?? {});
  return Object.fromEntries(
    Object.entries(desired)
      .filter(([field, value]) =>
        field !== 'managerId' &&
        typeof value === 'string' &&
        previous[field] !== cleanValue(field, value),
      )
      .map(([field, value]) => [field, value as string]),
  );
}

function projectionsEqual(
  desired: Record<string, unknown>,
  delivered: Record<string, unknown> | undefined,
): boolean {
  if (delivered === undefined) return false;
  return JSON.stringify(cleanProjection(desired)) ===
    JSON.stringify(cleanProjection(delivered));
}

function cleanProjection(
  projection: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(projection)
      .filter(([, value]) => value !== undefined && value !== null)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, value]) => [
        key,
        cleanValue(key, value),
      ]),
  );
}

function cleanValue(field: string, value: unknown): unknown {
  return field === 'employeeId' && typeof value === 'string'
    ? value.trim().toLowerCase()
    : value;
}
