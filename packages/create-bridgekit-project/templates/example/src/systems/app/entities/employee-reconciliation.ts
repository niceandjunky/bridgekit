// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type {
  PersistedSyncLog,
  ReconciliationState,
  SyncPersistenceContribution,
  SyncPersistenceContributionContext,
  SyncPersistenceModule,
  SyncPersistenceContributionEffect,
} from '@niceandjunky/bridgekit-engine';
import {
  defineSyncPersistenceContribution,
  type BoundEntityPersistenceRegistry,
} from '@niceandjunky/bridgekit-engine';
import type {
  ContractRegistry,
} from '@niceandjunky/bridgekit-engine';
import {
  hrEmployeeRecordSchema,
} from '../../hr/entities/employee.js';
import type {
  SyncPolicy,
} from '../../registry.js';
import {
  type EmployeeRepository,
} from '../entity-persistence.js';
import type {
  MatchingRules,
} from './employee.js';
import {
  deriveEmployeeMatchingRules,
  EmployeeMatchingRules,
  getIdentityFields,
  getFullMatchAlternatives,
  matchRecords,
  normaliseIdentityValue,
  type EmployeeDesiredProjection,
} from './employee.js';
import {
  markSyncLogsStateEffect,
} from '../sync/effects.js';

const EmployeeSchema = hrEmployeeRecordSchema;
const DesiredEmployeeProjectionSchema = EmployeeSchema.omit({
  id: true,
  legacyEmployeeId: true,
});
const TargetEmployeeSchema = hrEmployeeRecordSchema.extend({
  id: z.union([
    z.number().int().positive(),
    z.string().trim().min(1),
  ]),
});
const reconciliationSyncLogSchema = z.object({
  id: z.string().min(1),
  system_id: z.string().min(1),
  external_id: z.string().min(1),
  identifier: z.string().nullable(),
  payload: z.string(),
  transfer_projection: z.string(),
  observation_metadata: z.string().nullable().optional(),
  polling_run_id: z.string().min(1),
}).strict();
const reconciliationProjectionSchema = z.object({
  employeeId: z.string().optional(),
  firstName: z.string().optional(),
  lastName: z.string().optional(),
  email: z.string().optional(),
  department: z.string().optional(),
  startDate: z.string().optional(),
  managerId: z.number().optional(),
}).passthrough();
const reconciliationParsedLogSchema = z.object({
  log: reconciliationSyncLogSchema,
  record: z.record(z.string(), z.unknown()),
  desiredProjection: reconciliationProjectionSchema,
}).strict();
const reconciliationIdentityPlanSchema = z.object({
  internalId: z.string().min(1).optional(),
  record: z.record(z.string(), z.unknown()),
  employeeId: z.string().optional(),
}).strict();
const reconciliationMappingPlanSchema = z.object({
  log: reconciliationSyncLogSchema,
  identity: reconciliationIdentityPlanSchema,
  state: z.enum(['UNMAPPED', 'PENDING_MANUAL_REVIEW', 'MAPPED']),
}).strict();
const employeeReconciliationContributionInputSchema = z.object({
  reconciliationRunId: z.string().min(1),
  sourcePollingRunId: z.string().min(1),
  dependencies: z.object({
    sourceSystemId: z.string().min(1),
    targetSystemId: z.string().min(1),
    entityId: z.string().min(1),
    syncPolicy: z.object({
      fullCoverage: z.boolean().optional(),
      exclusive: z.boolean().optional(),
    }).strict().optional(),
  }).strict(),
  source: z.custom<ParsedSyncLog[]>(
    (value) =>
      Array.isArray(value) &&
      value.every((entry) =>
        reconciliationParsedLogSchema.safeParse(entry).success
      ),
  ),
  desiredMappings: z.custom<
    Map<string, ReconciliationMappingPlan[]>
  >((value) =>
    value instanceof Map &&
    [...value].every(([key, mappings]) =>
      typeof key === 'string' &&
      Array.isArray(mappings) &&
      mappings.every((mapping) =>
        reconciliationMappingPlanSchema.safeParse(mapping).success
      )
    )
  ),
  allRecords: z.custom<ParsedSyncLog[]>(
    (value) =>
      Array.isArray(value) &&
      value.every((entry) =>
        reconciliationParsedLogSchema.safeParse(entry).success
      ),
  ),
  outcomes: z.custom<Map<string, ReconciliationState>>((value) =>
    value instanceof Map &&
    [...value].every(([key, state]) =>
      typeof key === 'string' &&
      (state === 'UNMAPPED' ||
       state === 'PENDING_MANUAL_REVIEW' ||
       state === 'MAPPED')
    )
  ),
  matchedCount: z.number().int().nonnegative(),
  unmappedCount: z.number().int().nonnegative(),
  pendingManualReviewCount: z.number().int().nonnegative(),
});
const employeeReconciliationContributionOutcomeSchema = z.object({
  state: z.enum(['SUCCESS', 'PARTIAL']),
  invariant: z.object({
    matchedCount: z.number().int().nonnegative(),
    unmappedCount: z.number().int().nonnegative(),
    pendingManualReviewCount: z.number().int().nonnegative(),
    policySatisfied: z.boolean(),
  }).strict(),
  effects: z.object({
    completeReconciliation: z.object({
      reconciliationRunId: z.string().min(1),
      result: z.object({
        matchedCount: z.number().int().nonnegative(),
        unmappedCount: z.number().int().nonnegative(),
        pendingManualReviewCount: z.number().int().nonnegative(),
        status: z.enum(['SUCCESS', 'PARTIAL']),
        policySatisfied: z.boolean(),
      }).strict(),
    }).strict(),
  }).strict(),
}).strict();
type EmployeeReconciliationContributionInvariant = z.infer<
  typeof employeeReconciliationContributionOutcomeSchema
>['invariant'];
export interface ReconciliationProcess {
  name: string;
  intervalMs: number;
  run(): Promise<void>;
}

export type ReconciliationWorkerInterface = ReconciliationProcess;
export type ReconciliationProcessRegistry =
  Map<string, ReconciliationProcess>;

export type ReconciliationSyncPolicy =
  Partial<Pick<SyncPolicy, 'fullCoverage' | 'exclusive'>>;

export interface ReconciliationProcessDependencies {
  appDatabase: EmployeeReconciliationDatabase;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  matchingRules?: MatchingRules;
  contractRegistry?: ContractRegistry;
  syncPolicy?: ReconciliationSyncPolicy;
  recordSchema?: z.ZodType<Record<string, unknown>>;
}

export type EmployeeReconciliationEvidence = Pick<
  SyncPersistenceModule,
  | 'findReconciliationIdentity'
  | 'hasOtherMappedExternalRecord'
  | 'listLatestSyncLogs'
>;

export interface EmployeeReconciliationDatabase {
  readonly sync: SyncPersistenceModule;
}

export interface ReconciliationResult {
  runId: string;
  matchedCount: number;
  unmappedCount: number;
  pendingManualReviewCount: number;
  policySatisfied: boolean;
  status: 'SUCCESS' | 'PARTIAL';
}

interface ParsedSyncLog {
  log: PersistedSyncLog;
  record: Record<string, unknown>;
  desiredProjection: EmployeeDesiredProjection;
}

interface CandidateMatch {
  target: ParsedSyncLog;
  state: ReconciliationState;
}

interface ReconciliationIdentityPlan {
  internalId?: string;
  record: Record<string, unknown>;
  employeeId?: string;
}

interface ReconciliationMappingPlan {
  log: PersistedSyncLog;
  identity: ReconciliationIdentityPlan;
  state: ReconciliationState;
}

export function createReconciliationProcess(
  dependencies: ReconciliationProcessDependencies,
  intervalMs = 21600000,
): ReconciliationWorkerInterface {
  validateReconciliationInterval(intervalMs);

  return {
    name: `reconcile-${dependencies.entityId}`,
    intervalMs,
    run: async () => {
      try {
        await reconcileEmployeeRecords(dependencies);
      } catch {
        // reconcileEmployeeRecords records the failure in reconciliation_runs.
      }
    },
  };
}

export function registerReconciliationProcess(
  registry: ReconciliationProcessRegistry,
  process: Omit<ReconciliationWorkerInterface, 'intervalMs'>,
  intervalMs: number,
): ReconciliationWorkerInterface {
  validateReconciliationInterval(intervalMs);
  const registered = {
    ...process,
    intervalMs,
  };
  registry.set(process.name, registered);
  return registered;
}

export async function reconcileEmployeeRecords(
  dependencies: ReconciliationProcessDependencies,
): Promise<ReconciliationResult> {
  const runId = randomUUID();
  const database = dependencies.appDatabase;

  try {
    const matchingRules =
      dependencies.matchingRules
      ?? deriveEmployeeMatchingRules(dependencies.contractRegistry);
    const sourcePollingRunId =
      database.sync.getLatestCompletePollingRunId(
        dependencies.sourceSystemId,
        dependencies.entityId,
      );
    if (sourcePollingRunId === undefined) {
      await database.sync.applyReconciliationContribution(
        'employee-reconciliation',
        runId,
        {
          reconciliationRunId: runId,
          sourcePollingRunId: runId,
          dependencies: {
            sourceSystemId: dependencies.sourceSystemId,
            targetSystemId: dependencies.targetSystemId,
            entityId: dependencies.entityId,
          },
          source: [],
          desiredMappings: new Map(),
          allRecords: [],
          outcomes: new Map(),
          matchedCount: 0,
          unmappedCount: 0,
          pendingManualReviewCount: 0,
        },
      );
      throw new Error('Reconciliation requires a complete source snapshot');
    }
    const sourceLogs = await selectLatestSyncLogs(
      database,
      dependencies,
      true,
    );
    const targetLogs = await selectLatestSyncLogs(
      database,
      dependencies,
      false,
    );
    const source = sourceLogs.map((log) =>
      parseEmployeeSyncLog(log, dependencies.recordSchema, matchingRules),
    );
    const target = targetLogs.map((log) =>
      parseEmployeeSyncLog(
        log,
        dependencies.recordSchema ?? TargetEmployeeSchema,
        matchingRules,
      ),
    );
    const duplicateLogIds = new Set([
      ...findDuplicateLogIds(source, matchingRules),
      ...findDuplicateLogIds(target, matchingRules),
    ]);
    const candidateGroups = source.map((sourceRecord) => ({
      source: sourceRecord,
      candidates: target
        .map((targetRecord): CandidateMatch => ({
          target: targetRecord,
          state: matchRecords(
            sourceRecord.record,
            targetRecord.record,
            matchingRules,
          ),
        }))
        .filter((candidate) => candidate.state !== 'UNMAPPED'),
    }));
    const candidateComponents = buildCandidateComponents(candidateGroups);
    const outcomes = new Map<string, ReconciliationState>();
    const desiredMappings = new Map<string, ReconciliationMappingPlan[]>();

    const allRecords = [...source, ...target];
    const sharedPendingIdentities = await findSharedPendingIdentities(
      database,
      dependencies,
      allRecords,
    );
    for (const parsed of allRecords) {
      if (await findMappedIdentity(database, dependencies, parsed.log)) {
        outcomes.set(parsed.log.id, 'MAPPED');
      }
    }
    await reviewMappedAuthorityConflicts(
      database,
      dependencies,
      allRecords,
      matchingRules,
      outcomes,
      desiredMappings,
      sharedPendingIdentities,
    );

    for (const component of candidateComponents) {
      const group = component.groups[0];
      const candidate = group?.candidates[0];
      if (
        component.records.some(({ log }) => duplicateLogIds.has(log.id)) ||
        hasIdentityConflict(
          component.records,
          matchingRules,
        )
      ) {
        await queuePendingGroup(
          database,
          dependencies,
          component.records,
          outcomes,
          desiredMappings,
          sharedPendingIdentities,
        );
        continue;
      }
      const isUniqueFullMatch =
        component.groups.length === 1 &&
        component.records.length === 2 &&
        group?.candidates.length === 1 &&
        candidate?.state === 'MAPPED';

      if (isUniqueFullMatch) {
        const sourceGroup = group;
        const fullCandidate = candidate;
        const sourceIdentity = await findMappedIdentity(
          database,
          dependencies,
          sourceGroup.source.log,
        );
        const targetIdentity = await findMappedIdentity(
          database,
          dependencies,
          fullCandidate.target.log,
        );

        if (
          sourceIdentity &&
          targetIdentity &&
          sourceIdentity !== targetIdentity
        ) {
          await queuePendingGroup(
            database,
            dependencies,
            [sourceGroup.source, fullCandidate.target],
            outcomes,
            desiredMappings,
            sharedPendingIdentities,
          );
          continue;
        }

        const internalId =
          sourceIdentity ??
          targetIdentity ??
          await findActiveIdentity(
            database,
            dependencies,
            sourceGroup.source.log,
          ) ??
          await findActiveIdentity(
            database,
            dependencies,
            fullCandidate.target.log,
          );
        const identity = createIdentityPlan(
          sourceGroup.source.record,
          internalId,
          true,
        );
        const violatesMappedExclusivity =
          internalId !== undefined && (await hasOtherMappedExternalRecord(
            database,
            dependencies,
            sourceGroup.source.log,
            internalId,
          ) ||
          await hasOtherMappedExternalRecord(
            database,
            dependencies,
            fullCandidate.target.log,
            internalId,
          ));

        if (violatesMappedExclusivity) {
          await queuePendingGroup(
            database,
            dependencies,
            [sourceGroup.source, fullCandidate.target],
            outcomes,
            desiredMappings,
            sharedPendingIdentities,
          );
          continue;
        }

        queueMapping(
          desiredMappings,
          sourceGroup.source.log,
          identity,
          'MAPPED',
        );
        queueMapping(
          desiredMappings,
          fullCandidate.target.log,
          identity,
          'MAPPED',
        );
        setOutcome(outcomes, sourceGroup.source.log.id, 'MAPPED');
        setOutcome(outcomes, fullCandidate.target.log.id, 'MAPPED');
        continue;
      }

      await queuePendingGroup(
        database,
        dependencies,
        component.records,
        outcomes,
        desiredMappings,
        sharedPendingIdentities,
      );
    }

    await queuePendingGroup(
      database,
      dependencies,
      allRecords.filter(({ log }) =>
        duplicateLogIds.has(log.id) && !outcomes.has(log.id),
      ),
      outcomes,
      desiredMappings,
      sharedPendingIdentities,
    );

    for (const parsed of allRecords) {
      if (!outcomes.has(parsed.log.id)) {
        const sourceIdentity =
          parsed.log.system_id === dependencies.sourceSystemId
            ? await findLegacyEmployeeIdentity(
                database,
                dependencies,
                parsed.log,
                parsed.record,
              )
            : undefined;
        const internalId =
          await findUnmappedIdentity(database, dependencies, parsed.log) ??
          (
            parsed.log.system_id === dependencies.sourceSystemId
              ? await database.sync.findReconciliationIdentity(
                  dependencies.entityId,
                  parsed.log,
                  'ARCHIVED',
                ) ?? sourceIdentity
              : undefined
          );
        queueMapping(
          desiredMappings,
          parsed.log,
          createIdentityPlan(
            parsed.record,
            internalId,
            parsed.log.system_id === dependencies.sourceSystemId,
          ),
          parsed.log.system_id === dependencies.sourceSystemId
            ? 'MAPPED'
            : 'UNMAPPED',
        );
        outcomes.set(
          parsed.log.id,
          parsed.log.system_id === dependencies.sourceSystemId
            ? 'MAPPED'
            : 'UNMAPPED',
        );
      }
    }

    let matchedCount = 0;
    let unmappedCount = 0;
    let pendingManualReviewCount = 0;
    for (const state of outcomes.values()) {
      if (state === 'MAPPED') {
        matchedCount += 1;
      } else if (state === 'PENDING_MANUAL_REVIEW') {
        pendingManualReviewCount += 1;
      } else {
        unmappedCount += 1;
      }
    }

    function buildCandidateComponents(
      groups: Array<{
        source: ParsedSyncLog;
        candidates: CandidateMatch[];
      }>,
    ): Array<{
      groups: typeof groups;
      records: ParsedSyncLog[];
    }> {
      const records = new Map<string, ParsedSyncLog>();
      const edges = new Map<string, Set<string>>();
      for (const group of groups) {
        if (group.candidates.length === 0) {
          continue;
        }
        records.set(group.source.log.id, group.source);
        for (const candidate of group.candidates) {
          records.set(candidate.target.log.id, candidate.target);
          const sourceEdges = edges.get(group.source.log.id) ?? new Set<string>();
          sourceEdges.add(candidate.target.log.id);
          edges.set(group.source.log.id, sourceEdges);
          const targetEdges = edges.get(candidate.target.log.id) ?? new Set<string>();
          targetEdges.add(group.source.log.id);
          edges.set(candidate.target.log.id, targetEdges);
        }
      }

      const components: Array<{
        groups: typeof groups;
        records: ParsedSyncLog[];
      }> = [];
      const visited = new Set<string>();
      for (const start of records.keys()) {
        if (visited.has(start)) {
          continue;
        }
        const recordIds = new Set<string>();
        const pending = [start];
        while (pending.length > 0) {
          const current = pending.pop()!;
          if (recordIds.has(current)) {
            continue;
          }
          recordIds.add(current);
          visited.add(current);
          for (const neighbour of edges.get(current) ?? []) {
            if (!recordIds.has(neighbour)) {
              pending.push(neighbour);
            }
          }
        }
        components.push({
          groups: groups.filter((group) =>
            recordIds.has(group.source.log.id) &&
            group.candidates.length > 0,
          ),
          records: [...recordIds]
            .map((id) => records.get(id)!)
            .sort((left, right) => left.log.id.localeCompare(right.log.id)),
        });
      }
      return components;
    }

    const aggregate = await database.sync.applyReconciliationContribution<
      z.infer<typeof employeeReconciliationContributionInputSchema>,
      EmployeeReconciliationContributionInvariant
    >(
      'employee-reconciliation',
      runId,
      {
        reconciliationRunId: runId,
        sourcePollingRunId,
        dependencies: {
          sourceSystemId: dependencies.sourceSystemId,
          targetSystemId: dependencies.targetSystemId,
          entityId: dependencies.entityId,
          ...(dependencies.syncPolicy === undefined
            ? {}
            : { syncPolicy: dependencies.syncPolicy }),
        },
        source,
        desiredMappings,
        allRecords,
        outcomes,
        matchedCount,
        unmappedCount,
        pendingManualReviewCount,
      },
    );


    return {
      runId,
      matchedCount,
      unmappedCount,
      pendingManualReviewCount,
      policySatisfied: aggregate.invariant.policySatisfied,
      status: aggregate.state === 'SUCCESS' ? 'SUCCESS' : 'PARTIAL',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Employee reconciliation failed: ${message}`, {
      cause: error,
    });
  }
}

export function createEmployeeReconciliationContribution(
  context: SyncPersistenceContributionContext,
): SyncPersistenceContribution<
  z.infer<typeof employeeReconciliationContributionInputSchema>
> {
  const database: EmployeeReconciliationDatabase = { sync: context.sync };
  const employeeRepository =
    context.entities.getRepository<EmployeeRepository>('EmployeeRepository');
  return defineSyncPersistenceContribution({
      kind: 'APPLY_SYNC_RECONCILIATION_CONTRIBUTION',
      name: 'employee-reconciliation',
      inputSchema: employeeReconciliationContributionInputSchema,
      outcomeSchema: employeeReconciliationContributionOutcomeSchema,
      plan: (input) => ({
        beginReconciliation: {
          reconciliationRunId: input.reconciliationRunId,
          sourceSystemId: input.dependencies.sourceSystemId,
          targetSystemId: input.dependencies.targetSystemId,
          entityId: input.dependencies.entityId,
        },
      }),
      verify: (input, outcome) => {
        const effect = outcome.effects?.completeReconciliation;
        if (
          input.matchedCount !== outcome.invariant.matchedCount ||
          input.unmappedCount !== outcome.invariant.unmappedCount ||
          input.pendingManualReviewCount !==
            outcome.invariant.pendingManualReviewCount ||
          (
            outcome.state === 'SUCCESS' &&
            outcome.invariant.policySatisfied !== true
          ) ||
          effect?.reconciliationRunId !== input.reconciliationRunId
        ) {
          throw new Error(
            'Employee reconciliation contribution persisted mismatched ' +
              'invariants',
          );
        }
      },
      contribute: async function* (input) {
      const {
        dependencies: commandDependencies,
        source,
        desiredMappings,
        allRecords,
        outcomes,
        matchedCount,
        unmappedCount,
        pendingManualReviewCount,
      } = input;
      const dependencies: ReconciliationProcessDependencies = {
        ...commandDependencies,
        appDatabase: database,
      };
      const resolvedMappings = new Map<string, Array<{
        log: PersistedSyncLog;
        internalId: string;
        state: ReconciliationState;
      }>>();
      for (const parsed of source) {
        const employeeId = stringValue(parsed.record.employeeId);
        const internalId = employeeId === undefined
          ? undefined
          : await findActiveIdentity(database, dependencies, parsed.log);
        if (internalId !== undefined && employeeId !== undefined) {
          await employeeRepository.update(
            internalId,
            { employeeId },
          );
        }
      }
      for (const mappings of desiredMappings.values()) {
        for (const mapping of mappings) {
          const internalId = await resolveIdentityPlan(
            context.entities,
            mapping.identity,
          );
          if (
            mapping.log.system_id === dependencies.sourceSystemId &&
            mapping.identity.employeeId !== undefined
          ) {
            await employeeRepository.update(
              internalId,
              { employeeId: mapping.identity.employeeId },
            );
          }
          const resolved = {
            log: mapping.log,
            internalId,
            state: mapping.state,
          };
          const logMappings = resolvedMappings.get(mapping.log.id) ?? [];
          logMappings.push(resolved);
          resolvedMappings.set(mapping.log.id, logMappings);
          if (
            mapping.log.system_id === dependencies.sourceSystemId &&
            mapping.state === 'MAPPED' &&
            await findActiveIdentity(
              database,
              dependencies,
              mapping.log,
            ) === undefined
          ) {
            yield {
              effect: 'replaceReconciliationMapping',
              entityId: dependencies.entityId,
              log: mapping.log,
              internalId,
            };
          }
          yield upsertMapping(
            dependencies,
            mapping.log,
            internalId,
            mapping.state,
          );
        }
      }

      for (const parsed of source) {
        const internalId = await findActiveIdentity(
          database,
          dependencies,
          parsed.log,
        );
        if (internalId === undefined) {
          throw new Error(
            `No canonical identity resolved for HR record ${parsed.log.external_id}`,
          );
        }
        await employeeRepository.updateCanonicalProjection(
          internalId,
          parsed.desiredProjection,
        );
        yield {
          effect: 'upsertDesiredProjection',
          entityId: dependencies.entityId,
          desired: {
            log: parsed.log,
            internalId,
            targetSystemId: dependencies.targetSystemId,
            projection: parsed.desiredProjection,
            sourcePresent: true,
          },
        };
      }
      yield {
        effect: 'markDesiredProjectionsAbsent',
        entityId: dependencies.entityId,
        sourceSystemId: dependencies.sourceSystemId,
        targetSystemId: dependencies.targetSystemId,
        pollingRunId: input.sourcePollingRunId,
        presentExternalIds: source.map(({ log }) => log.external_id),
      };

      yield archiveSupersededReconciliationMappings(
        dependencies,
        allRecords,
        resolvedMappings,
        outcomes,
      );

      const policySatisfied = await validateSyncPolicy(
        dependencies.syncPolicy,
        allRecords,
        outcomes,
        database,
        dependencies,
      );
      const status: ReconciliationResult['status'] =
        pendingManualReviewCount > 0 ||
        unmappedCount > 0 ||
        !policySatisfied
        ? 'PARTIAL'
        : 'SUCCESS';

      for (const parsed of allRecords) {
        yield markSyncLogsStateEffect(
          [parsed.log],
          outcomes.get(parsed.log.id) ?? 'UNMAPPED',
        );
      }

      return {
        state: status,
        invariant: {
          matchedCount,
          unmappedCount,
          pendingManualReviewCount,
          policySatisfied,
        },
        effects: {
          completeReconciliation: {
            reconciliationRunId: input.reconciliationRunId,
            result: {
              matchedCount,
              unmappedCount,
              pendingManualReviewCount,
              status,
              policySatisfied,
            },
          },
        },
      };
      },
      });
}

async function selectLatestSyncLogs(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  source: boolean,
): Promise<PersistedSyncLog[]> {
  return await database.sync.listLatestSyncLogs(
    source ? dependencies.sourceSystemId : dependencies.targetSystemId,
    dependencies.entityId,
  );
}

function parseEmployeeSyncLog(
  log: PersistedSyncLog,
  recordSchema: z.ZodType<Record<string, unknown>> = EmployeeSchema,
  matchingRules: MatchingRules = EmployeeMatchingRules,
): ParsedSyncLog {
  const payload: unknown = JSON.parse(log.payload);
  const transferProjection: unknown = JSON.parse(log.transfer_projection);
  const desiredProjection = DesiredEmployeeProjectionSchema.parse(
    removeBlankIdentityValues(transferProjection, matchingRules),
  );
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload)) {
    return {
      log,
      record: recordSchema.parse(
        removeBlankIdentityValues(payload, matchingRules),
      ),
      desiredProjection,
    };
  }

  return {
    log,
    record: recordSchema.parse(payload),
    desiredProjection,
  };
}

function removeBlankIdentityValues(
  value: unknown,
  matchingRules: MatchingRules,
): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const record = { ...(value as Record<string, unknown>) };
  for (const field of getIdentityFields(matchingRules)) {
    if (typeof record[field] === 'string' && record[field].trim().length === 0) {
      delete record[field];
    }
  }
  return record;
}

async function reviewMappedAuthorityConflicts(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  records: readonly ParsedSyncLog[],
  rules: MatchingRules,
  outcomes: Map<string, ReconciliationState>,
  desiredMappings: Map<string, ReconciliationMappingPlan[]>,
  sharedPendingIdentities: ReadonlySet<string>,
): Promise<void> {
  const recordsByIdentity = new Map<string, ParsedSyncLog[]>();
  for (const parsed of records) {
    const identity = await findMappedIdentity(
      database,
      dependencies,
      parsed.log,
    );
    if (identity === undefined) {
      continue;
    }
    const group = recordsByIdentity.get(identity) ?? [];
    group.push(parsed);
    recordsByIdentity.set(identity, group);
  }
  for (const group of recordsByIdentity.values()) {
    if (group.length > 1 && hasIdentityConflict(group, rules)) {
      await queuePendingGroup(
        database,
        dependencies,
        group,
        outcomes,
        desiredMappings,
        sharedPendingIdentities,
      );
    }
  }
}

async function queuePendingGroup(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  records: ParsedSyncLog[],
  outcomes: Map<string, ReconciliationState>,
  desiredMappings: Map<string, ReconciliationMappingPlan[]>,
  sharedPendingIdentities: ReadonlySet<string>,
): Promise<void> {
  for (const parsed of records) {
    if (!await findMappedIdentity(database, dependencies, parsed.log)) {
      const activeIdentity =
        await findActiveIdentity(database, dependencies, parsed.log);
      const pendingIdentity =
        await database.sync.findReconciliationIdentity(
          dependencies.entityId,
          parsed.log,
          'PENDING_MANUAL_REVIEW',
        );
      queueMapping(
        desiredMappings,
        parsed.log,
        createIdentityPlan(
          parsed.record,
          pendingIdentity !== undefined &&
            sharedPendingIdentities.has(pendingIdentity)
            ? undefined
            : activeIdentity,
          parsed.log.system_id === dependencies.sourceSystemId,
        ),
        'PENDING_MANUAL_REVIEW',
      );
    }
    setOutcome(outcomes, parsed.log.id, 'PENDING_MANUAL_REVIEW');
  }
}

async function findSharedPendingIdentities(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  records: readonly ParsedSyncLog[],
): Promise<ReadonlySet<string>> {
  const usageCounts = new Map<string, number>();
  for (const { log } of records) {
    const identity = await database.sync.findReconciliationIdentity(
      dependencies.entityId,
      log,
      'PENDING_MANUAL_REVIEW',
    );
    if (identity !== undefined) {
      usageCounts.set(identity, (usageCounts.get(identity) ?? 0) + 1);
    }
  }
  return new Set(
    [...usageCounts]
      .filter(([, count]) => count > 1)
      .map(([identity]) => identity),
  );
}

function hasIdentityConflict(
  records: readonly ParsedSyncLog[],
  rules: MatchingRules,
): boolean {
  for (const field of getIdentityFields(rules)) {
    const values = records.flatMap((parsed) => {
      if (
        !Object.prototype.hasOwnProperty.call(parsed.record, field)
      ) {
        return [];
      }
      const value = normaliseIdentityValue(
        parsed.record[field],
        rules.normalisation?.[field],
      );
      return value === undefined ? [] : [value];
    });
    if (values.some((value) => value !== values[0])) {
      return true;
    }
  }
  return false;
}

function findDuplicateLogIds(
  records: readonly ParsedSyncLog[],
  rules: MatchingRules,
): ReadonlySet<string> {
  const duplicateIds = new Set<string>();

  for (const alternative of getFullMatchAlternatives(rules)) {
    const recordsByEvidence = new Map<string, ParsedSyncLog[]>();
    for (const parsed of records) {
      const values = alternative.map((field) =>
        normaliseIdentityValue(
          parsed.record[field],
          rules.normalisation?.[field],
        ),
      );
      if (values.some((value) => value === undefined)) {
        continue;
      }
      const evidence = JSON.stringify(values);
      const matches = recordsByEvidence.get(evidence) ?? [];
      matches.push(parsed);
      recordsByEvidence.set(evidence, matches);
    }
    for (const matches of recordsByEvidence.values()) {
      if (matches.length > 1) {
        for (const match of matches) {
          duplicateIds.add(match.log.id);
        }
      }
    }
  }

  return duplicateIds;
}

function queueMapping(
  desiredMappings: Map<string, ReconciliationMappingPlan[]>,
  log: PersistedSyncLog,
  identity: ReconciliationIdentityPlan,
  state: ReconciliationState,
): void {
  const mappings = desiredMappings.get(log.id) ?? [];
  if (!mappings.some((mapping) =>
    mapping.identity === identity && mapping.state === state,
  )) {
    mappings.push({ log, identity, state });
    desiredMappings.set(log.id, mappings);
  }
}

function setOutcome(
  outcomes: Map<string, ReconciliationState>,
  logId: string,
  state: ReconciliationState,
): void {
  const current = outcomes.get(logId);
  if (
    state === 'PENDING_MANUAL_REVIEW' ||
    current === undefined ||
    (current === 'MAPPED' && state === 'UNMAPPED')
  ) {
    outcomes.set(logId, state);
  }
}

function upsertMapping(
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
  internalId: string,
  state: ReconciliationState,
): Extract<
  SyncPersistenceContributionEffect,
  { effect: 'upsertReconciliationMapping' }
> {
  return {
    effect: 'upsertReconciliationMapping',
    entityId: dependencies.entityId,
    mapping: {
      log,
      internalId,
      state,
    },
  };
}

async function materialiseEmployeeIdentity(
  entities: BoundEntityPersistenceRegistry,
  record: Record<string, unknown>,
  employeeId?: string,
): Promise<string> {
  return (await entities.materialize({
    entityId: 'entity-employee',
    employeeId,
    person: {
      firstName: stringValue(record.firstName),
      lastName: stringValue(record.lastName),
      email: stringValue(record.email),
    },
  })).internalId;
}

function createIdentityPlan(
  record: Record<string, unknown>,
  internalId?: string,
  authoritativeEmployeeId = false,
): ReconciliationIdentityPlan {
  return {
    record,
    internalId,
    ...(authoritativeEmployeeId && stringValue(record.employeeId) !== undefined
      ? { employeeId: stringValue(record.employeeId) }
      : {}),
  };
}

async function findLegacyEmployeeIdentity(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
  record: Record<string, unknown>,
): Promise<string | undefined> {
  const aliases = [...new Set([
    stringValue(record.legacyEmployeeId),
    stringValue(record.employeeId),
  ])].filter((alias): alias is string => alias !== undefined);
  for (const externalId of aliases) {
    const identity = await findActiveIdentity(
      database,
      dependencies,
      { ...log, external_id: externalId },
    );
    if (identity !== undefined) return identity;
  }
  return undefined;
}

async function resolveIdentityPlan(
  entities: BoundEntityPersistenceRegistry,
  identity: ReconciliationIdentityPlan,
): Promise<string> {
  identity.internalId ??= await materialiseEmployeeIdentity(
    entities,
    identity.record,
    identity.employeeId,
  );
  return identity.internalId;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

async function findActiveIdentity(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
): Promise<string | undefined> {
  return await database.sync.findReconciliationIdentity(
    dependencies.entityId,
    log,
    'ACTIVE',
  );
}

async function findUnmappedIdentity(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
): Promise<string | undefined> {
  return await database.sync.findReconciliationIdentity(
    dependencies.entityId,
    log,
    'UNMAPPED',
  );
}

function archiveSupersededReconciliationMappings(
  dependencies: ReconciliationProcessDependencies,
  records: ParsedSyncLog[],
  desiredMappings: Map<string, Array<{
    log: PersistedSyncLog;
    internalId: string;
    state: ReconciliationState;
  }>>,
  outcomes: Map<string, ReconciliationState>,
): Extract<
  SyncPersistenceContributionEffect,
  { effect: 'archiveSupersededReconciliationMappings' }
> {
  return {
    effect: 'archiveSupersededReconciliationMappings',
    entityId: dependencies.entityId,
    logs: records.map(({ log }) => log),
    desiredMappings,
    outcomes,
  };
}

async function validateSyncPolicy(
  policy: ReconciliationSyncPolicy | undefined,
  records: ParsedSyncLog[],
  outcomes: Map<string, ReconciliationState>,
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
): Promise<boolean> {
  const fullCoverage = policy?.fullCoverage ?? true;
  const exclusive = policy?.exclusive ?? true;
  const coverageSatisfied = !fullCoverage ||
    records
      .filter((parsed) =>
        parsed.log.system_id === dependencies.sourceSystemId,
      )
      .every((parsed) => outcomes.get(parsed.log.id) === 'MAPPED');
  const exclusiveViolations = exclusive
    ? await database.sync.countExclusiveMappingViolations(
        dependencies.entityId,
      )
    : 0;

  const targetCovered = !exclusive ||
    records
      .filter((parsed) =>
        parsed.log.system_id === dependencies.targetSystemId,
      )
      .every((parsed) => outcomes.get(parsed.log.id) === 'MAPPED');

  return coverageSatisfied && targetCovered && exclusiveViolations === 0;
}

async function findMappedIdentity(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
): Promise<string | undefined> {
  return await database.sync.findReconciliationIdentity(
    dependencies.entityId,
    log,
    'MAPPED',
  );
}

async function hasOtherMappedExternalRecord(
  database: EmployeeReconciliationDatabase,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
  internalId: string,
): Promise<boolean> {
  return await database.sync.hasOtherMappedExternalRecord(
    dependencies.entityId,
    log,
    internalId,
  );
}

function validateReconciliationInterval(intervalMs: number): void {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Reconciliation interval must be a positive integer');
  }
}
