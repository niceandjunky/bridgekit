// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type {
  SyncBootstrapRecordOutcome,
  SyncBootstrapReport,
} from '@niceandjunky/bridgekit-engine';
import {
  createLocalSyncBootstrapOperatorPersistenceGateway,
  requireSyncBootstrapOperatorResult,
  SyncBootstrapOperatorService,
} from '@niceandjunky/bridgekit-engine';
import type {
  PersistedSyncLog,
  ReconciliationState,
} from '@niceandjunky/bridgekit-engine';
import type { ContractRegistry } from '@niceandjunky/bridgekit-engine';
import {
  pollHrEmployees,
  type HrEmployeeSource,
} from '../../hr/sync/employee-polling.js';
import {
  pollEmployeeSnapshot,
  type EmployeeSnapshotSource,
} from './employee-snapshot.js';
import {
  deriveEmployeeMatchingRules,
  getIdentityFields,
  getFullMatchAlternatives,
  matchRecords,
  normaliseIdentityValue,
} from '../entities/employee.js';
import type {
  ActionDeliveryConnectionType,
  ActivateBootstrapReviewInput,
  SyncBootstrapActivationContribution,
  SyncBootstrapActivationContributionEffects,
  SyncBootstrapActivationPlan,
  SyncBootstrapActivationProcess,
  SyncBootstrapActivationResult,
  SyncPersistenceContributionContext,
  SyncPersistenceConnection,
  AsyncSyncPersistenceConnection,
} from '@niceandjunky/bridgekit-engine';
import {
  type EmployeeRepository,
} from '../entity-persistence.js';
import {
  createHrEmployeeSyncActions,
  parseHrEmployeeSyncSource,
} from '../../learning/processes/hr-employee-sync.js';
import type {
  PollingConnectionType,
  PollingDriver,
} from '../../hr/sync/polling-driver.js';
import type {
  HrEmployeePollingSource,
} from '../../hr/sync/hr-employee-polling-source.js';

const PROCESS_NAME = 'hr-employees-learning';
const ACTIVATION_SOURCE_SYSTEM = 'hr';
const ACTIVATION_EVENT_TYPE = 'employee-bootstrap-activated';
const SOURCE_SYSTEM_ID = 'system-hr';
const TARGET_SYSTEM_ID = 'system-learning';
const ENTITY_ID = 'entity-employee';

const targetEmployeeSchema = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z.email(),
});

const optionalLearningString = z.string().nullish()
  .transform((value) => value ?? undefined);
const learningEmployeeSnapshotSchema = z.object({
  id: z.union([z.string().trim().min(1), z.number().int()]),
  employeeId: z.union([z.string(), z.number()]).nullish()
    .transform((value) => value === null || value === undefined
      ? undefined
      : String(value)),
  email: z.email().nullish().transform((value) => value ?? undefined),
  firstName: optionalLearningString,
  lastName: optionalLearningString,
  department: optionalLearningString,
  startDate: optionalLearningString,
  managerId: z.union([z.string(), z.number()]).nullish()
    .transform((value) => value ?? undefined),
}).passthrough();

type EmployeeBootstrapPersistence =
  | Pick<SyncPersistenceConnection, 'sync'>
  | AsyncSyncPersistenceConnection;

interface RunEmployeeBootstrapBaseOptions {
  appDatabase: EmployeeBootstrapPersistence;
  sourceConnectionType?: PollingConnectionType;
  targetConnectionType?: ActionDeliveryConnectionType;
  deferBootstrapLifecycle?: boolean;
  contractRegistry?: ContractRegistry;
  processName?: string;
  bootstrapRunId?: string;
  syncRunId?: string;
  allowEmptySnapshot?: boolean;
  preserveMappings?: boolean;
}

export type RunEmployeeBootstrapOptions =
  RunEmployeeBootstrapBaseOptions & (
    | {
        refreshSnapshot?: undefined;
        hrEmployeeSource?: HrEmployeeSource;
        hrPollingDriver?: PollingDriver;
        hrEmployeePollingSource?: HrEmployeePollingSource;
        learningEmployeeSource: EmployeeSnapshotSource;
      }
    | {
        refreshSnapshot: 'source';
        hrEmployeeSource?: HrEmployeeSource;
        hrPollingDriver?: PollingDriver;
        hrEmployeePollingSource?: HrEmployeePollingSource;
        learningEmployeeSource?: EmployeeSnapshotSource;
      }
    | {
        refreshSnapshot: 'target';
        hrEmployeeSource?: HrEmployeeSource;
        hrPollingDriver?: PollingDriver;
        hrEmployeePollingSource?: HrEmployeePollingSource;
        learningEmployeeSource: EmployeeSnapshotSource;
      }
  );

type EmployeeBootstrapActivationPersistence =
  EmployeeBootstrapPersistence & {
    resolveCanonicalIdentity(
      entityId: string,
      systemId: string,
      externalId: string,
    ): string | undefined | Promise<string | undefined>;
  };

export interface EmployeeBootstrapProcess {
  name: string;
  run(): Promise<SyncBootstrapReport>;
}

export function createEmployeeBootstrapActivationProcess(
  database: EmployeeBootstrapActivationPersistence,
): SyncBootstrapActivationProcess {
  return {
    processName: PROCESS_NAME,
    activate: (input) => activateEmployeeBootstrap(database, input),
  };
}

export function createEmployeeBootstrapActivationContribution(
  hostContext: SyncPersistenceContributionContext,
): SyncBootstrapActivationContribution {
  return {
    processName: PROCESS_NAME,
    contribute: (plan, context) =>
      createEmployeeBootstrapActivationEffects(
        hostContext,
        plan,
        context,
      ),
  };
}

export async function activateEmployeeBootstrap(
  database: EmployeeBootstrapActivationPersistence,
  input: ActivateBootstrapReviewInput,
): Promise<SyncBootstrapActivationResult> {
  const { bootstrapRunId, ...intent } = input;
  const result = requireSyncBootstrapOperatorResult(
    await new SyncBootstrapOperatorService(
      createLocalSyncBootstrapOperatorPersistenceGateway(database.sync),
    ).execute({
      kind: 'ACTIVATE',
      processName: PROCESS_NAME,
      bootstrapRunId,
      input: intent,
    }),
  );
  return {
    bootstrapRunId: result.bootstrapRunId,
    status: 'SUCCESS',
    sourcePollingRunId: result.sourcePollingRunId,
    targetPollingRunId: result.targetPollingRunId,
    triggerId: result.triggerId,
    actionCount: result.actionCount,
    deliveryStatus: result.deliveryStatus,
  };
}

async function createEmployeeBootstrapActivationEffects(
  persistence: SyncPersistenceContributionContext,
  plan: SyncBootstrapActivationPlan,
  context: {
    bootstrapRunId: string;
    sourcePollingRunId: string;
    targetPollingRunId: string;
  },
): Promise<SyncBootstrapActivationContributionEffects> {
  const employeeRepository = persistence.entities.getRepository<
    EmployeeRepository
  >(
    'EmployeeRepository',
  );
  const internalIds = new Map<string, string>();
  const mappingEffects: NonNullable<
    SyncBootstrapActivationContributionEffects['mappingEffects']
  >[number][] = [];
  const desiredProjectionEffects: NonNullable<
    SyncBootstrapActivationContributionEffects['desiredProjectionEffects']
  >[number][] = [];
  for (const record of plan.records) {
    const source = parseHrEmployeeSyncSource(record.sourcePayload);
    let internalId = await persistence.sync.resolveCanonicalIdentity(
      plan.entityId,
      plan.sourceSystemId,
      record.sourceSystemRecordId,
    );
    if (internalId === undefined) {
      internalId = (await persistence.entities.materialize({
        entityId: plan.entityId,
        sourceSystem: 'hr',
        sourceExternalId: record.sourceSystemRecordId,
        employeeId: source.employeeId,
        person: {
          firstName: source.firstName,
          lastName: source.lastName,
          email: source.email,
        },
      })).internalId;
    }
    await employeeRepository.updateCanonicalProjection(
      internalId,
      record.desiredProjection,
    );
    mappingEffects.push({
      entityId: plan.entityId,
      internalId,
      systemId: plan.sourceSystemId,
      externalId: record.sourceSystemRecordId,
    });
    if (record.targetSystemRecordId !== undefined) {
      mappingEffects.push({
        entityId: plan.entityId,
        internalId,
        systemId: plan.targetSystemId,
        externalId: record.targetSystemRecordId,
      });
    }
    desiredProjectionEffects.push({
      entityId: plan.entityId,
      desired: {
        log: {
          id: `${context.bootstrapRunId}:${record.sourceSystemRecordId}`,
          system_id: plan.sourceSystemId,
          external_id: record.sourceSystemRecordId,
          identifier: source.email ?? null,
          payload: JSON.stringify(record.sourcePayload),
          transfer_projection: JSON.stringify(record.desiredProjection),
          polling_run_id: record.sourcePollingRunId,
        },
        internalId,
        targetSystemId: plan.targetSystemId,
        projection: record.desiredProjection,
        ...(record.deliveredProjection === undefined
          ? {}
          : { deliveredProjection: record.deliveredProjection }),
        sourcePresent: true,
      },
    });
    internalIds.set(record.sourceSystemRecordId, internalId);
  }
  for (const record of plan.records) {
    const managerSourceId = record.desiredProjection.managerId;
    if (managerSourceId === undefined) continue;
    const internalId = internalIds.get(record.sourceSystemRecordId);
    const managerInternalId = internalIds.get(String(managerSourceId));
    if (internalId === undefined || managerInternalId === undefined) {
      throw new Error(
        `No canonical manager identity resolved for HR record ` +
          record.sourceSystemRecordId,
      );
    }
    employeeRepository.update(
      internalId,
      { managerEmployeeId: managerInternalId },
    );
  }
  return {
    sourceSystem: ACTIVATION_SOURCE_SYSTEM,
    eventType: ACTIVATION_EVENT_TYPE,
    sourceId: context.bootstrapRunId,
    mappingEffects,
    desiredProjectionEffects,
    actions: createHrEmployeeSyncActions(plan.records, internalIds)
      .map(({ action }) => action),
    payload: {
      bootstrapRunId: context.bootstrapRunId,
      sourcePollingRunId: context.sourcePollingRunId,
      targetPollingRunId: context.targetPollingRunId,
      records: plan.records,
      internalIds: Object.fromEntries(internalIds),
    },
  };
}

export function createEmployeeBootstrapProcess(
  options: RunEmployeeBootstrapOptions,
): EmployeeBootstrapProcess {
  return {
    name: options.processName ?? PROCESS_NAME,
    run: () => runEmployeeBootstrap(options),
  };
}

export function runEmployeeBootstrap(
  options: RunEmployeeBootstrapOptions & {
    skipWhenIneligible: true;
  },
): Promise<SyncBootstrapReport | undefined>;
export function runEmployeeBootstrap(
  options: RunEmployeeBootstrapOptions,
): Promise<SyncBootstrapReport>;
export async function runEmployeeBootstrap(
  options: RunEmployeeBootstrapOptions & {
    skipWhenIneligible?: true;
  },
): Promise<SyncBootstrapReport | undefined> {
  const database = options.appDatabase;
  const processName = options.processName ?? PROCESS_NAME;
  const syncRunId = options.syncRunId ?? randomUUID();
  const bootstrapRunId = options.bootstrapRunId ?? randomUUID();
  const retainedSnapshots = options.refreshSnapshot === undefined
    ? undefined
    : await database.sync.getBootstrapSnapshots(bootstrapRunId);
  if (
    options.refreshSnapshot !== undefined &&
    retainedSnapshots === undefined
  ) {
    throw new Error(
      `Sync Bootstrap run ${bootstrapRunId} has no retained snapshot pair`,
    );
  }

  const ownsLifecycle = options.deferBootstrapLifecycle !== true;
  if (ownsLifecycle) {
    const start = await database.sync.beginBootstrap({
      bootstrapRunId,
      processName,
      sourceSystemId: SOURCE_SYSTEM_ID,
      targetSystemId: TARGET_SYSTEM_ID,
      entityId: ENTITY_ID,
      syncRunId,
    });
    if (
      start.bootstrapRunId !== bootstrapRunId ||
      start.phase !== 'BOOTSTRAPPING'
    ) {
      if (options.skipWhenIneligible === true) return undefined;
      throw new Error(
        `Sync Bootstrap run ${bootstrapRunId} is not eligible to start`,
      );
    }
  }

  try {
    const hrEmployeeSource = options.hrEmployeeSource;
    const hrPollingDriver = options.hrPollingDriver;
    const hrEmployeePollingSource = options.hrEmployeePollingSource;
    const learningEmployeeSource = options.learningEmployeeSource;
    let sourcePollingRunId: string;
    if (options.refreshSnapshot === 'target') {
      sourcePollingRunId = retainedSnapshots!.sourcePollingRunId;
    } else {
      if (
        hrEmployeeSource === undefined
        && hrPollingDriver === undefined
        && hrEmployeePollingSource === undefined
      ) {
        throwMissingRefreshSource('HR');
      }
      const pollingContext = {
        syncRunId,
        allowEmptySnapshot: options.allowEmptySnapshot,
        preserveMappings: options.preserveMappings ?? true,
      };
      const polling = hrEmployeePollingSource === undefined
        ? await pollHrEmployees({
            appDatabase: database,
            ...(hrPollingDriver === undefined
              ? { hrEmployeeSource: hrEmployeeSource! }
              : { hrPollingDriver }),
            connectionType: options.sourceConnectionType,
            ...pollingContext,
          })
        : await hrEmployeePollingSource.poll(pollingContext);
      sourcePollingRunId = polling.pollingRunId;
    }
    let targetPollingRunId: string;
    if (options.refreshSnapshot === 'source') {
      targetPollingRunId = retainedSnapshots!.targetPollingRunId;
    } else {
      if (learningEmployeeSource === undefined) {
        throwMissingRefreshSource('Learning');
      }
      targetPollingRunId = await pollLearningEmployeeSnapshot({
        appDatabase: database,
        learningEmployeeSource,
        connectionType: options.targetConnectionType ?? 'api',
        syncRunId,
        allowEmptySnapshot: options.allowEmptySnapshot,
      });
    }

    async function pollLearningEmployeeSnapshot(
      options: {
        appDatabase: EmployeeBootstrapPersistence;
        learningEmployeeSource: EmployeeSnapshotSource;
        connectionType: ActionDeliveryConnectionType;
        allowEmptySnapshot?: boolean;
        syncRunId: string;
      },
    ): Promise<string> {
      const rules = deriveEmployeeMatchingRules();
      const snapshot = await pollEmployeeSnapshot({
        appDatabase: options.appDatabase,
        source: options.learningEmployeeSource,
        systemId: TARGET_SYSTEM_ID,
        systemName: 'Learning',
        connectionType: options.connectionType,
        entityId: ENTITY_ID,
        syncRunId: options.syncRunId,
        failureName: 'Learning employee polling failed',
        emptySnapshotMessage: 'Learning Employee snapshot is empty',
        allowEmptySnapshot: options.allowEmptySnapshot,
        preserveMappings: true,
        mapRecords(rows) {
          const externalIds = new Set<string>();
          return rows.map((row) => {
            const employee = learningEmployeeSnapshotSchema.parse(row);
            const externalId = String(employee.id).trim();
            if (externalIds.has(externalId)) {
              throw new Error(
                `Duplicate Learning Employee source record ID: ${externalId}`,
              );
            }
            externalIds.add(externalId);
            return {
              id: randomUUID(),
              externalId,
              identifier: employee.email ?? null,
              mappingExternalIdAliases: [externalId],
              identityProjection: Object.fromEntries(
                getIdentityFields(rules).map((field) => [
                  field,
                  normaliseIdentityValue(
                    employee[field],
                    rules.normalisation?.[field],
                  ),
                ]),
              ),
              transferProjection: Object.fromEntries(
                [
                  'employeeId',
                  'email',
                  'firstName',
                  'lastName',
                  'department',
                  'startDate',
                  'managerId',
                ]
                  .filter((field) => employee[field] !== undefined)
                  .map((field) => [field, employee[field]]),
              ),
              sourceRepresentation: employee,
              observationMetadata: {
                observedAt: new Date().toISOString(),
              },
            };
          });
        },
      });
      return snapshot.pollingRunId;
    }

    const sourceLogs = await database.sync.listSyncLogsForPollingRun(
      sourcePollingRunId,
      SOURCE_SYSTEM_ID,
      ENTITY_ID,
    );
    const targetLogs = await database.sync.listSyncLogsForPollingRun(
      targetPollingRunId,
      TARGET_SYSTEM_ID,
      ENTITY_ID,
    );
    const records = await buildBootstrapRecords(
      database,
      sourceLogs,
      targetLogs,
      options.contractRegistry,
    );
    const counts = {
      total: records.length,
      autoMatches: records.filter(
        ({ outcome }) => outcome === 'AUTO_MATCH',
      ).length,
      plannedCreates: records.filter(
        ({ outcome }) => outcome === 'PLANNED_CREATE',
      ).length,
      unmanaged: records.filter(
        ({ outcome }) => outcome === 'UNMANAGED',
      ).length,
      pendingManualReview: records.filter(
        ({ outcome }) => outcome === 'PENDING_MANUAL_REVIEW',
      ).length,
    };
    const report: SyncBootstrapReport = {
      bootstrapRunId,
      processName,
      sourceSystemId: SOURCE_SYSTEM_ID,
      targetSystemId: TARGET_SYSTEM_ID,
      syncRunId,
      sourcePollingRunId,
      targetPollingRunId,
      status: counts.pendingManualReview > 0 ? 'PARTIAL' : 'SUCCESS',
      records,
      counts,
    };
    if (ownsLifecycle) {
      const inspection = await database.sync.inspectBootstrap({
        processName,
        bootstrapRunId,
      });
      await database.sync.completeBootstrap({
        processName,
        bootstrapRunId,
        expectedRevision: inspection.revision,
        report,
      });
    }
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (ownsLifecycle) {
      const inspection = await database.sync.inspectBootstrap({
        processName,
        bootstrapRunId,
      });
      await database.sync.failBootstrap({
        processName,
        bootstrapRunId,
        expectedRevision: inspection.revision,
        message,
      });
    }
    throw new Error(`Employee Sync Bootstrap failed: ${message}`, {
      cause: error,
    });
  }
}

function throwMissingRefreshSource(system: 'HR' | 'Learning'): never {
  throw new Error(`${system} snapshot source is required for this Bootstrap`);
}

type BootstrapReconciliationDatabase = EmployeeBootstrapPersistence;

async function buildBootstrapRecords(
  database: BootstrapReconciliationDatabase,
  sourceLogs: readonly PersistedSyncLog[],
  targetLogs: readonly PersistedSyncLog[],
  contractRegistry?: ContractRegistry,
): Promise<SyncBootstrapRecordOutcome[]> {
  const rules = deriveEmployeeMatchingRules(contractRegistry);
  const source = sourceLogs.map(parseLog);
  const target = targetLogs.map(parseLog);
  const allRecords = [...source, ...target];
  const duplicateIds = findDuplicateRecordIds(allRecords, rules);
  const edges: CandidateEdge[] = [];
  for (const sourceRecord of source) {
    for (const targetRecord of target) {
      const state = matchRecords(
        sourceRecord.record,
        targetRecord.record,
        rules,
      );
      const sourceIdentity = await database.sync.findReconciliationIdentity(
        ENTITY_ID,
        sourceRecord.log,
        'ACTIVE',
      );
      const targetIdentity = await database.sync.findReconciliationIdentity(
        ENTITY_ID,
        targetRecord.log,
        'ACTIVE',
      );
      const pinnedConflict =
        state === 'UNMAPPED' &&
        sourceIdentity !== undefined &&
        sourceIdentity === targetIdentity;
      const partialEvidence =
        state === 'UNMAPPED' &&
        hasPartialIdentityEvidence(
          sourceRecord.record,
          targetRecord.record,
          rules,
        );
      const mappingConflict = await hasMappingConflict(
        database,
        sourceRecord.log,
        targetRecord.log,
        state,
      );
      if (state !== 'UNMAPPED' || pinnedConflict || partialEvidence) {
        edges.push({
          source: sourceRecord,
          target: targetRecord,
          state: pinnedConflict || mappingConflict || partialEvidence
            ? 'PENDING_MANUAL_REVIEW'
            : state,
          conflict: pinnedConflict || mappingConflict,
        });
      }
    }
  }

  const records: SyncBootstrapRecordOutcome[] = [];
  const classifiedIds = new Set<string>();
  for (const component of buildCandidateComponents(edges)) {
    const automatic = component.records.length === 2 &&
      component.edges.length === 1 &&
      component.edges[0]?.state === 'MAPPED' &&
      component.records.every(({ log }) => !duplicateIds.has(log.id));
    const reason = component.records.some(({ log }) =>
      duplicateIds.has(log.id),
    )
      ? 'DUPLICATE_IDENTITY_EVIDENCE'
      : component.records.length !== 2 || component.edges.length !== 1
        ? 'AMBIGUOUS_MATCH'
      : component.edges.some(({ conflict }) => conflict)
        ? 'MAPPING_CONFLICT'
        : component.edges.some(({ state }) =>
            state === 'PENDING_MANUAL_REVIEW',
          )
          ? 'PARTIAL_MATCH'
          : 'AMBIGUOUS_MATCH';

    for (const record of component.records) {
      classifiedIds.add(record.log.id);
      const candidateIds = component.records
        .filter((candidate) =>
          candidate.log.system_id !== record.log.system_id,
        )
        .map(({ log }) => log.external_id)
        .sort();
      records.push({
        systemId: record.log.system_id,
        externalId: record.log.external_id,
        outcome: automatic ? 'AUTO_MATCH' : 'PENDING_MANUAL_REVIEW',
        reason: automatic ? 'UNIQUE_FULL_MATCH' : reason,
        candidateIds,
      });
    }
  }

  for (const sourceRecord of source) {
    if (!classifiedIds.has(sourceRecord.log.id)) {
      records.push(duplicateIds.has(sourceRecord.log.id)
        ? reviewRecord(
            sourceRecord.log,
            'DUPLICATE_IDENTITY_EVIDENCE',
            [],
          )
        : targetEmployeeSchema.safeParse(sourceRecord.record).success
        ? {
            systemId: SOURCE_SYSTEM_ID,
            externalId: sourceRecord.log.external_id,
            outcome: 'PLANNED_CREATE',
            reason: 'SOURCE_ONLY',
            candidateIds: [],
          }
        : reviewRecord(
            sourceRecord.log,
            'TARGET_CONTRACT_INVALID',
            [],
          ));
    }
  }

  for (const targetRecord of target) {
    if (!classifiedIds.has(targetRecord.log.id)) {
      records.push(duplicateIds.has(targetRecord.log.id)
        ? reviewRecord(
            targetRecord.log,
            'DUPLICATE_IDENTITY_EVIDENCE',
            [],
          )
        : {
            systemId: TARGET_SYSTEM_ID,
            externalId: targetRecord.log.external_id,
            outcome: 'UNMANAGED',
            reason: 'TARGET_ONLY',
            candidateIds: [],
          });
    }
  }

  return records.sort(compareBootstrapRecords);
}

interface CandidateEdge {
  source: ReturnType<typeof parseLog>;
  target: ReturnType<typeof parseLog>;
  state: ReconciliationState;
  conflict: boolean;
}

function buildCandidateComponents(edges: readonly CandidateEdge[]): Array<{
  records: Array<ReturnType<typeof parseLog>>;
  edges: CandidateEdge[];
}> {
  const records = new Map<string, ReturnType<typeof parseLog>>();
  const neighbours = new Map<string, Set<string>>();
  for (const edge of edges) {
    records.set(edge.source.log.id, edge.source);
    records.set(edge.target.log.id, edge.target);
    const sourceNeighbours = neighbours.get(edge.source.log.id) ?? new Set();
    sourceNeighbours.add(edge.target.log.id);
    neighbours.set(edge.source.log.id, sourceNeighbours);
    const targetNeighbours = neighbours.get(edge.target.log.id) ?? new Set();
    targetNeighbours.add(edge.source.log.id);
    neighbours.set(edge.target.log.id, targetNeighbours);
  }

  const components: Array<{
    records: Array<ReturnType<typeof parseLog>>;
    edges: CandidateEdge[];
  }> = [];
  const visited = new Set<string>();
  for (const start of records.keys()) {
    if (visited.has(start)) continue;
    const componentIds = new Set<string>();
    const pending = [start];
    while (pending.length > 0) {
      const current = pending.pop()!;
      if (componentIds.has(current)) continue;
      componentIds.add(current);
      visited.add(current);
      for (const neighbour of neighbours.get(current) ?? []) {
        if (!componentIds.has(neighbour)) pending.push(neighbour);
      }
    }
    components.push({
      records: [...componentIds]
        .map((id) => records.get(id)!)
        .sort((left, right) =>
          left.log.external_id.localeCompare(right.log.external_id),
        ),
      edges: edges.filter((edge) =>
        componentIds.has(edge.source.log.id) &&
        componentIds.has(edge.target.log.id),
      ),
    });
  }
  return components;
}

function parseLog(log: PersistedSyncLog): {
  log: PersistedSyncLog;
  record: Record<string, unknown>;
} {
  return {
    log,
    record: z.record(z.string(), z.unknown()).parse(JSON.parse(log.payload)),
  };
}

function findDuplicateRecordIds(
  records: readonly {
    log: PersistedSyncLog;
    record: Record<string, unknown>;
  }[],
  rules: ReturnType<typeof deriveEmployeeMatchingRules>,
): Set<string> {
  const duplicates = new Set<string>();
  for (const alternative of getFullMatchAlternatives(rules)) {
    const buckets = new Map<string, string[]>();
    for (const parsed of records) {
      const values = alternative.map((field) =>
        normaliseIdentityValue(
          parsed.record[field],
          rules.normalisation?.[field],
        ),
      );
      if (values.some((value) => value === undefined)) continue;
      const key = `${parsed.log.system_id}:${JSON.stringify(values)}`;
      const ids = buckets.get(key) ?? [];
      ids.push(parsed.log.id);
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

function hasPartialIdentityEvidence(
  left: Record<string, unknown>,
  right: Record<string, unknown>,
  rules: ReturnType<typeof deriveEmployeeMatchingRules>,
): boolean {
  return getIdentityFields(rules).some((field) => {
    const leftValue = normaliseIdentityValue(
      left[field],
      rules.normalisation?.[field],
    );
    const rightValue = normaliseIdentityValue(
      right[field],
      rules.normalisation?.[field],
    );
    return leftValue !== undefined && leftValue === rightValue;
  });
}

async function hasMappingConflict(
  database: BootstrapReconciliationDatabase,
  sourceLog: PersistedSyncLog,
  targetLog: PersistedSyncLog,
  state: ReconciliationState,
): Promise<boolean> {
  const sourceIdentity = await database.sync.findReconciliationIdentity(
    ENTITY_ID,
    sourceLog,
    'ACTIVE',
  );
  const targetIdentity = await database.sync.findReconciliationIdentity(
    ENTITY_ID,
    targetLog,
    'ACTIVE',
  );
  return state === 'PENDING_MANUAL_REVIEW' ||
    (
      sourceIdentity !== undefined &&
      targetIdentity !== undefined &&
      sourceIdentity !== targetIdentity
    ) ||
    (
      sourceIdentity !== undefined &&
      await database.sync.hasOtherMappedExternalRecord(
        ENTITY_ID,
        targetLog,
        sourceIdentity,
      )
    ) ||
    (
      targetIdentity !== undefined &&
      await database.sync.hasOtherMappedExternalRecord(
        ENTITY_ID,
        sourceLog,
        targetIdentity,
      )
    );
}

function reviewRecord(
  log: PersistedSyncLog,
  reason: string,
  candidateIds: string[],
): SyncBootstrapRecordOutcome {
  return {
    systemId: log.system_id,
    externalId: log.external_id,
    outcome: 'PENDING_MANUAL_REVIEW',
    reason,
    candidateIds,
  };
}

function compareBootstrapRecords(
  left: SyncBootstrapRecordOutcome,
  right: SyncBootstrapRecordOutcome,
): number {
  return left.systemId.localeCompare(right.systemId) ||
    left.externalId.localeCompare(right.externalId);
}
