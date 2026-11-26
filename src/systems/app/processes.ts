// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type {
  AppPersistence,
  PersistedSyncLog,
} from '../../db/database.js';
import type { ReconciliationState } from '../../db/database.js';
import type { SyncPolicy } from '../registry.js';
import type { MatchingRules } from './entities/employee.matching-rules.js';
import { matchRecords } from './entities/employee.matching-rules.js';

export const EmployeeSchema = z.object({
  id: z.string().trim().min(1),
  email: z.string().trim().email().optional(),
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
});

export type Employee = z.infer<typeof EmployeeSchema>;

export interface PollingProcess {
  name: string;
  intervalMs: number;
  run(): Promise<void>;
}

export type PollingProcessRegistry = Map<
  string,
  PollingProcess
>;

export type PollingWorkerInterface = PollingProcess;

export type ReconciliationWorkerInterface = PollingProcess;
export type ReconciliationProcessRegistry = PollingProcessRegistry;

export type ReconciliationSyncPolicy =
  Partial<Pick<SyncPolicy, 'fullCoverage' | 'exclusive'>>;

export interface ReconciliationProcessDependencies {
  appDatabase: AppPersistence;
  sourceSystemId: string;
  targetSystemId: string;
  entityId: string;
  matchingRules: MatchingRules;
  syncPolicy?: ReconciliationSyncPolicy;
  recordSchema?: z.ZodType<Record<string, unknown>>;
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
}

interface CandidateMatch {
  target: ParsedSyncLog;
  state: ReconciliationState;
}

export interface HrDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

export interface PollHrEmployeesOptions {
  appDatabase: AppPersistence;
  hrDatabase: HrDatabase;
  syncRunId?: string;
}

export interface PollHrEmployeesResult {
  syncRunId: string;
  recordCount: number;
  status: 'SUCCESS';
}

export interface HrEmployeePollingDependencies {
  appDatabase: AppPersistence;
  hrDatabase: HrDatabase;
  syncRunId?: string;
}

const HR_SYSTEM_ID = 'system-hr';
const EMPLOYEE_ENTITY_ID = 'entity-employee';

export async function pollHrEmployees(
  options: PollHrEmployeesOptions,
): Promise<PollHrEmployeesResult> {
  const syncRunId = options.syncRunId ?? randomUUID();
  const pollingRunId = randomUUID();

  try {
    if (!options.appDatabase.open) {
      throw new Error('APP database is unavailable');
    }

    options.appDatabase.ensurePollingEntities();
    options.appDatabase.beginPollingRun(
      pollingRunId,
      HR_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
    );

    const rows = options.hrDatabase.prepare(
      'SELECT * FROM employees',
    ).all() as Array<Record<string, unknown>>;

    const employees = rows.map((row) => EmployeeSchema.parse({
      id: row.id,
      email: row.email,
      firstName: row.firstName ?? row.first_name,
      lastName: row.lastName ?? row.last_name,
    }));

    options.appDatabase.completePollingRun(
      pollingRunId,
      HR_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
      syncRunId,
      employees.map((employee) => ({
        id: randomUUID(),
        externalId: employee.id,
        identifier: employee.email ?? null,
        payload: employee,
      })),
    );

    return {
      syncRunId,
      recordCount: employees.length,
      status: 'SUCCESS',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error ? error : new Error(message);
    const pollingError = new Error(`HR employee polling failed: ${message}`, {
      cause,
    });

    if (options.appDatabase.open) {
      try {
        options.appDatabase.failPollingRun(
          pollingRunId,
          pollingError.message,
        );
      } catch {
        // Preserve the original polling failure if APP logging also fails.
      }
    }

    throw pollingError;
  }
}

export const hrEmployeePollingProcess: Omit<PollingProcess, 'intervalMs'> = {
  name: 'hr-employees',
  run: async () => {
    throw new Error('Configure hrEmployeePollingProcess via createHrEmployeePollingProcess');
  },
};

export function createHrEmployeePollingProcess(
  dependencies: HrEmployeePollingDependencies,
  intervalMs = 21600000,
): PollingProcess {
  return {
    name: 'hr-employees',
    intervalMs,
    run: async () => {
      await pollHrEmployees(dependencies);
    },
  };
}

export function registerPollingProcess(
  registry: PollingProcessRegistry,
  process: Omit<PollingProcess, 'intervalMs'>,
  intervalMs: number,
): PollingProcess {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Polling interval must be a positive integer');
  }

  const registered: PollingProcess = {
    ...process,
    intervalMs,
  };
  registry.set(process.name, registered);
  return registered;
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

  database.beginReconciliationRun(
    runId,
    dependencies.sourceSystemId,
    dependencies.targetSystemId,
    dependencies.entityId,
  );

  try {
    const sourceLogs = selectLatestSyncLogs(database, dependencies, true);
    const targetLogs = selectLatestSyncLogs(database, dependencies, false);
    const source = sourceLogs.map((log) =>
      parseEmployeeSyncLog(log, dependencies.recordSchema),
    );
    const target = targetLogs.map((log) =>
      parseEmployeeSyncLog(log, dependencies.recordSchema),
    );
    const candidateGroups = source.map((sourceRecord) => ({
      source: sourceRecord,
      candidates: target
        .map((targetRecord): CandidateMatch => ({
          target: targetRecord,
          state: matchRecords(
            sourceRecord.record,
            targetRecord.record,
            dependencies.matchingRules,
          ),
        }))
        .filter((candidate) => candidate.state !== 'UNMAPPED'),
    }));
    const outcomes = new Map<string, ReconciliationState>();
    const desiredMappings = new Map<string, Array<{
      log: PersistedSyncLog;
      internalId: string;
      state: ReconciliationState;
    }>>();

    const allRecords = [...source, ...target];
    for (const parsed of allRecords) {
      if (findMappedIdentity(database, dependencies, parsed.log)) {
        outcomes.set(parsed.log.id, 'MAPPED');
      }
    }

    for (const group of candidateGroups) {
      if (group.candidates.length === 0) {
        continue;
      }

      const singleCandidate = group.candidates.length === 1
        ? group.candidates[0]
        : undefined;
      const reverseCandidateCount = singleCandidate
        ? candidateGroups.filter((otherGroup) =>
          otherGroup.candidates.some((candidate) =>
            candidate.target.log.id === singleCandidate.target.log.id,
          ),
        ).length
        : 0;
      const isUniqueFullMatch =
        singleCandidate?.state === 'MAPPED' &&
        reverseCandidateCount === 1;

      if (isUniqueFullMatch) {
        const sourceIdentity = findMappedIdentity(
          database,
          dependencies,
          group.source.log,
        );
        const targetIdentity = findMappedIdentity(
          database,
          dependencies,
          singleCandidate.target.log,
        );

        if (
          sourceIdentity &&
          targetIdentity &&
          sourceIdentity !== targetIdentity
        ) {
          queuePendingGroup(
            database,
            dependencies,
            [group.source, singleCandidate.target],
            outcomes,
            desiredMappings,
          );
          continue;
        }

        const internalId =
          sourceIdentity ??
          targetIdentity ??
          findActiveIdentity(database, dependencies, group.source.log) ??
          findActiveIdentity(
            database,
            dependencies,
            singleCandidate.target.log,
          ) ??
          randomUUID();
        const violatesMappedExclusivity =
          hasOtherMappedExternalRecord(
            database,
            dependencies,
            group.source.log,
            internalId,
          ) ||
          hasOtherMappedExternalRecord(
            database,
            dependencies,
            singleCandidate.target.log,
            internalId,
          );

        if (violatesMappedExclusivity) {
          queuePendingGroup(
            database,
            dependencies,
            [group.source, singleCandidate.target],
            outcomes,
            desiredMappings,
          );
          continue;
        }

        queueMapping(
          desiredMappings,
          group.source.log,
          internalId,
          'MAPPED',
        );
        queueMapping(
          desiredMappings,
          singleCandidate.target.log,
          internalId,
          'MAPPED',
        );
        setOutcome(outcomes, group.source.log.id, 'MAPPED');
        setOutcome(outcomes, singleCandidate.target.log.id, 'MAPPED');
        continue;
      }

      queuePendingGroup(
        database,
        dependencies,
        [group.source, ...group.candidates.map((candidate) => candidate.target)],
        outcomes,
        desiredMappings,
      );
    }

    for (const parsed of allRecords) {
      if (!outcomes.has(parsed.log.id)) {
        const internalId =
          findUnmappedIdentity(database, dependencies, parsed.log) ??
          randomUUID();
        queueMapping(
          desiredMappings,
          parsed.log,
          internalId,
          'UNMAPPED',
        );
        outcomes.set(parsed.log.id, 'UNMAPPED');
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

    let policySatisfied = false;
    let status: ReconciliationResult['status'] = 'PARTIAL';

    const reconcile = database.transaction(() => {
      for (const mappings of desiredMappings.values()) {
        for (const mapping of mappings) {
          upsertMapping(
            database,
            dependencies,
            mapping.log,
            mapping.internalId,
            mapping.state,
          );
        }
      }

      archiveSupersededPendingMappings(
        database,
        dependencies,
        allRecords,
        desiredMappings,
        outcomes,
      );

      policySatisfied = validateSyncPolicy(
        dependencies.syncPolicy,
        allRecords,
        outcomes,
        database,
        dependencies,
      );
      status = pendingManualReviewCount > 0 ||
        unmappedCount > 0 ||
        !policySatisfied
        ? 'PARTIAL'
        : 'SUCCESS';

      for (const parsed of allRecords) {
        markSyncLogsState(
          database,
          [parsed.log],
          outcomes.get(parsed.log.id) ?? 'UNMAPPED',
        );
      }

      database.completeReconciliationRun(runId, {
        matchedCount,
        unmappedCount,
        pendingManualReviewCount,
        status,
        policySatisfied,
      });
    });
    reconcile();

    return {
      runId,
      matchedCount,
      unmappedCount,
      pendingManualReviewCount,
      policySatisfied,
      status,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    database.failReconciliationRun(runId, message);
    throw new Error(`Employee reconciliation failed: ${message}`, {
      cause: error,
    });
  }
}

function selectLatestSyncLogs(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  source: boolean,
): PersistedSyncLog[] {
  return database.listLatestSyncLogs(
    source ? dependencies.sourceSystemId : dependencies.targetSystemId,
    dependencies.entityId,
  );
}

function parseEmployeeSyncLog(
  log: PersistedSyncLog,
  recordSchema: z.ZodType<Record<string, unknown>> = EmployeeSchema,
): ParsedSyncLog {
  return {
    log,
    record: recordSchema.parse(JSON.parse(log.payload)),
  };
}

function queuePendingGroup(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  records: ParsedSyncLog[],
  outcomes: Map<string, ReconciliationState>,
  desiredMappings: Map<string, Array<{
    log: PersistedSyncLog;
    internalId: string;
    state: ReconciliationState;
  }>>,
): void {
  const mappedIdentity = records
    .map(({ log }) => findMappedIdentity(database, dependencies, log))
    .find((identity): identity is string => identity !== undefined);
  const activeIdentity = records
    .map(({ log }) => findActiveIdentity(database, dependencies, log))
    .find((identity): identity is string => identity !== undefined);
  const internalId = mappedIdentity ?? activeIdentity ?? randomUUID();

  for (const parsed of records) {
    if (!findMappedIdentity(database, dependencies, parsed.log)) {
      queueMapping(
        desiredMappings,
        parsed.log,
        internalId,
        'PENDING_MANUAL_REVIEW',
      );
    }
    setOutcome(outcomes, parsed.log.id, 'PENDING_MANUAL_REVIEW');
  }
}

function queueMapping(
  desiredMappings: Map<string, Array<{
    log: PersistedSyncLog;
    internalId: string;
    state: ReconciliationState;
  }>>,
  log: PersistedSyncLog,
  internalId: string,
  state: ReconciliationState,
): void {
  const mappings = desiredMappings.get(log.id) ?? [];
  if (!mappings.some((mapping) =>
    mapping.internalId === internalId && mapping.state === state,
  )) {
    mappings.push({ log, internalId, state });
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
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
  internalId: string,
  state: ReconciliationState,
): void {
  database.upsertReconciliationMapping(dependencies.entityId, {
    log,
    internalId,
    state,
  });
}

function findActiveIdentity(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
): string | undefined {
  return database.findReconciliationIdentity(
    dependencies.entityId,
    log,
    'ACTIVE',
  );
}

function findUnmappedIdentity(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
): string | undefined {
  return database.findReconciliationIdentity(
    dependencies.entityId,
    log,
    'UNMAPPED',
  );
}

function archiveSupersededPendingMappings(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  records: ParsedSyncLog[],
  desiredMappings: Map<string, Array<{
    log: PersistedSyncLog;
    internalId: string;
    state: ReconciliationState;
  }>>,
  outcomes: Map<string, ReconciliationState>,
): void {
  database.archiveSupersededPendingMappings(
    dependencies.entityId,
    records.map(({ log }) => log),
    desiredMappings,
    outcomes,
  );
}

function validateSyncPolicy(
  policy: ReconciliationSyncPolicy | undefined,
  records: ParsedSyncLog[],
  outcomes: Map<string, ReconciliationState>,
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
): boolean {
  const fullCoverage = policy?.fullCoverage ?? true;
  const exclusive = policy?.exclusive ?? true;
  const coverageSatisfied = !fullCoverage ||
    records
      .filter((parsed) =>
        parsed.log.system_id === dependencies.sourceSystemId,
      )
      .every((parsed) => outcomes.get(parsed.log.id) === 'MAPPED');
  const exclusiveViolations = exclusive
    ? database.countExclusiveMappingViolations(dependencies.entityId)
    : 0;

  const targetCovered = !exclusive ||
    records
      .filter((parsed) =>
        parsed.log.system_id === dependencies.targetSystemId,
      )
      .every((parsed) => outcomes.get(parsed.log.id) === 'MAPPED');

  return coverageSatisfied && targetCovered && exclusiveViolations === 0;
}

function findMappedIdentity(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
): string | undefined {
  return database.findReconciliationIdentity(
    dependencies.entityId,
    log,
    'MAPPED',
  );
}

function hasOtherMappedExternalRecord(
  database: AppPersistence,
  dependencies: ReconciliationProcessDependencies,
  log: PersistedSyncLog,
  internalId: string,
): boolean {
  return database.hasOtherMappedExternalRecord(
    dependencies.entityId,
    log,
    internalId,
  );
}

function markSyncLogsState(
  database: AppPersistence,
  logs: PersistedSyncLog[],
  state: 'MAPPED' | 'PENDING_MANUAL_REVIEW' | 'UNMAPPED',
): void {
  database.markSyncLogsState(logs, state);
}

function validateReconciliationInterval(intervalMs: number): void {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Reconciliation interval must be a positive integer');
  }
}
