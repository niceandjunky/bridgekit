import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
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
  appDatabase: Database.Database;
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

interface LatestSyncLog {
  id: string;
  system_id: string;
  external_id: string;
  identifier: string | null;
  payload: string;
}

interface ParsedSyncLog {
  log: LatestSyncLog;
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
  appDatabase: Database.Database;
  hrDatabase: HrDatabase;
  syncRunId?: string;
}

export interface PollHrEmployeesResult {
  syncRunId: string;
  recordCount: number;
  status: 'SUCCESS';
}

export interface HrEmployeePollingDependencies {
  appDatabase: Database.Database;
  hrDatabase: HrDatabase;
  syncRunId?: string;
}

const HR_SYSTEM_ID = 'system-hr';
const EMPLOYEE_ENTITY_ID = 'entity-employee';

function ensureAppEntityRecords(appDatabase: Database.Database): void {
  appDatabase.prepare(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES (?, 'HR', 'postgres', 1)
    ON CONFLICT(id) DO NOTHING
  `).run(HR_SYSTEM_ID);

  appDatabase.prepare(`
    INSERT INTO entities (id, name, zod_schema)
    VALUES (?, 'Employee', ?)
    ON CONFLICT(id) DO NOTHING
  `).run(
    EMPLOYEE_ENTITY_ID,
    JSON.stringify({
      identifierFields: ['email'],
      externalIdField: 'id',
    }),
  );
}

export async function pollHrEmployees(
  options: PollHrEmployeesOptions,
): Promise<PollHrEmployeesResult> {
  const syncRunId = options.syncRunId ?? randomUUID();
  const pollingRunId = randomUUID();

  try {
    if (!options.appDatabase.open) {
      throw new Error('APP database is unavailable');
    }

    ensureAppEntityRecords(options.appDatabase);

    options.appDatabase.prepare(`
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
    `).run(pollingRunId, HR_SYSTEM_ID, EMPLOYEE_ENTITY_ID);

    const rows = options.hrDatabase.prepare(
      'SELECT * FROM employees',
    ).all() as Array<Record<string, unknown>>;

    const employees = rows.map((row) => EmployeeSchema.parse({
      id: row.id,
      email: row.email,
      firstName: row.firstName ?? row.first_name,
      lastName: row.lastName ?? row.last_name,
    }));

    const insertSyncLog = options.appDatabase.prepare(`
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identifier, payload, sync_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(system_id, entity_id, external_id, sync_run_id)
      DO NOTHING
    `);

    const writeRun = options.appDatabase.transaction(() => {
      for (const employee of employees) {
        insertSyncLog.run(
          randomUUID(),
          HR_SYSTEM_ID,
          EMPLOYEE_ENTITY_ID,
          employee.id,
          employee.email ?? null,
          JSON.stringify(employee),
          syncRunId,
        );
      }

      options.appDatabase.prepare(`
        UPDATE polling_runs
        SET record_count = ?, status = 'SUCCESS', completed_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(employees.length, pollingRunId);
    });
    writeRun();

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
        options.appDatabase.prepare(`
          UPDATE polling_runs
          SET status = 'FAILED',
              error_message = ?,
              completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(pollingError.message, pollingRunId);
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

  database.prepare(`
    INSERT INTO reconciliation_runs (
      id, source_system_id, target_system_id, entity_id
    ) VALUES (?, ?, ?, ?)
  `).run(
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
      log: LatestSyncLog;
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

      database.prepare(`
        UPDATE reconciliation_runs
        SET completed_at = CURRENT_TIMESTAMP,
            matched_count = ?,
            unmapped_count = ?,
            pending_manual_review_count = ?,
            status = ?,
            policy_satisfied = ?,
            status_message = ?
        WHERE id = ?
      `).run(
        matchedCount,
        unmappedCount,
        pendingManualReviewCount,
        status,
        policySatisfied ? 1 : 0,
        policySatisfied
          ? `Reconciliation completed: ${matchedCount} matched, ` +
            `${unmappedCount} unmapped, ` +
            `${pendingManualReviewCount} pending manual review; policy satisfied`
          : `Reconciliation completed: ${matchedCount} matched, ` +
            `${unmappedCount} unmapped, ` +
            `${pendingManualReviewCount} pending manual review; policy unsatisfied`,
        runId,
      );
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
    database.prepare(`
      UPDATE reconciliation_runs
      SET completed_at = CURRENT_TIMESTAMP,
          status = 'PARTIAL',
          policy_satisfied = 0,
          status_message = ?
      WHERE id = ?
    `).run(`Reconciliation failed: ${message}`, runId);
    throw new Error(`Employee reconciliation failed: ${message}`, {
      cause: error,
    });
  }
}

function selectLatestSyncLogs(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  source: boolean,
): LatestSyncLog[] {
  return database.prepare(`
    WITH ranked AS (
      SELECT
        id,
        system_id,
        external_id,
        identifier,
        payload,
        ROW_NUMBER() OVER (
          PARTITION BY system_id, entity_id, external_id
          ORDER BY created_at DESC, rowid DESC
        ) AS rank
      FROM sync_logs
      WHERE system_id = ?
        AND entity_id = ?
    )
    SELECT id, system_id, external_id, identifier, payload
    FROM ranked
    WHERE rank = 1
  `).all(
    source ? dependencies.sourceSystemId : dependencies.targetSystemId,
    dependencies.entityId,
  ) as LatestSyncLog[];
}

function parseEmployeeSyncLog(
  log: LatestSyncLog,
  recordSchema: z.ZodType<Record<string, unknown>> = EmployeeSchema,
): ParsedSyncLog {
  return {
    log,
    record: recordSchema.parse(JSON.parse(log.payload)),
  };
}

function queuePendingGroup(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  records: ParsedSyncLog[],
  outcomes: Map<string, ReconciliationState>,
  desiredMappings: Map<string, Array<{
    log: LatestSyncLog;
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
    log: LatestSyncLog;
    internalId: string;
    state: ReconciliationState;
  }>>,
  log: LatestSyncLog,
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
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  log: LatestSyncLog,
  internalId: string,
  state: ReconciliationState,
): void {
  const existingMapped = database.prepare(`
    SELECT internal_id
    FROM mappings
    WHERE entity_id = ?
      AND system_id = ?
      AND external_id = ?
      AND state = 'MAPPED'
  `).get(
    dependencies.entityId,
    log.system_id,
    log.external_id,
  ) as { internal_id: string } | undefined;

  if (existingMapped) {
    if (state === 'MAPPED' && existingMapped.internal_id !== internalId) {
      throw new Error(
        `Mapped identity conflict for ${log.system_id}:${log.external_id}`,
      );
    }
    return;
  }

  const reusable = database.prepare(`
    SELECT id, state, identifier
    FROM mappings
    WHERE entity_id = ?
      AND system_id = ?
      AND external_id = ?
      AND internal_id = ?
      AND (
        (? = 'MAPPED' AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED'))
        OR (? = 'PENDING_MANUAL_REVIEW'
          AND state IN ('PENDING_MANUAL_REVIEW', 'UNMAPPED'))
        OR (? = 'UNMAPPED' AND state = 'UNMAPPED')
      )
    LIMIT 1
  `).get(
    dependencies.entityId,
    log.system_id,
    log.external_id,
    internalId,
    state,
    state,
    state,
  ) as {
    id: string;
    state: ReconciliationState | 'ARCHIVED';
    identifier: string | null;
  } | undefined;

  if (reusable) {
    if (reusable.state === state && reusable.identifier === log.identifier) {
      return;
    }
    database.prepare(`
      UPDATE mappings
      SET state = ?, identifier = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(state, log.identifier, reusable.id);
    return;
  }

  database.prepare(`
    INSERT INTO mappings (
      id, entity_id, system_id, internal_id, external_id, identifier, state
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    randomUUID(), dependencies.entityId, log.system_id, internalId,
    log.external_id, log.identifier, state,
  );
}

function findActiveIdentity(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  log: LatestSyncLog,
): string | undefined {
  const mapping = database.prepare(`
    SELECT internal_id
    FROM mappings
    WHERE entity_id = ?
      AND system_id = ?
      AND external_id = ?
      AND state != 'ARCHIVED'
    ORDER BY CASE state
      WHEN 'MAPPED' THEN 0
      WHEN 'PENDING_MANUAL_REVIEW' THEN 1
      ELSE 2
    END, updated_at DESC
    LIMIT 1
  `).get(
    dependencies.entityId,
    log.system_id,
    log.external_id,
  ) as { internal_id: string } | undefined;

  return mapping?.internal_id;
}

function findUnmappedIdentity(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  log: LatestSyncLog,
): string | undefined {
  const mapping = database.prepare(`
    SELECT internal_id
    FROM mappings
    WHERE entity_id = ?
      AND system_id = ?
      AND external_id = ?
      AND state = 'UNMAPPED'
    ORDER BY updated_at DESC
    LIMIT 1
  `).get(
    dependencies.entityId,
    log.system_id,
    log.external_id,
  ) as { internal_id: string } | undefined;

  return mapping?.internal_id;
}

function archiveSupersededPendingMappings(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  records: ParsedSyncLog[],
  desiredMappings: Map<string, Array<{
    internalId: string;
    state: ReconciliationState;
  }>>,
  outcomes: Map<string, ReconciliationState>,
): void {
  const archive = database.prepare(`
    UPDATE mappings
    SET state = 'ARCHIVED', updated_at = CURRENT_TIMESTAMP
    WHERE id = ?
  `);

  for (const { log } of records) {
    const pendingRows = database.prepare(`
      SELECT id, internal_id
      FROM mappings
      WHERE entity_id = ?
        AND system_id = ?
        AND external_id = ?
        AND state = 'PENDING_MANUAL_REVIEW'
    `).all(
      dependencies.entityId,
      log.system_id,
      log.external_id,
    ) as Array<{ id: string; internal_id: string }>;
    const desiredPending = new Set(
      (desiredMappings.get(log.id) ?? [])
        .filter((mapping) => mapping.state === 'PENDING_MANUAL_REVIEW')
        .map((mapping) => mapping.internalId),
    );

    for (const mapping of pendingRows) {
      if (
        outcomes.get(log.id) !== 'PENDING_MANUAL_REVIEW' ||
        !desiredPending.has(mapping.internal_id)
      ) {
        archive.run(mapping.id);
      }
    }
  }
}

function validateSyncPolicy(
  policy: ReconciliationSyncPolicy | undefined,
  records: ParsedSyncLog[],
  outcomes: Map<string, ReconciliationState>,
  database: Database.Database,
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
    ? database.prepare(`
        SELECT COUNT(*) AS count
        FROM (
          SELECT internal_id
          FROM mappings
          WHERE entity_id = ?
            AND state = 'MAPPED'
          GROUP BY system_id, internal_id
          HAVING COUNT(*) > 1
        )
      `).get(dependencies.entityId) as { count: number }
    : { count: 0 };

  const targetCovered = !exclusive ||
    records
      .filter((parsed) =>
        parsed.log.system_id === dependencies.targetSystemId,
      )
      .every((parsed) => outcomes.get(parsed.log.id) === 'MAPPED');

  return coverageSatisfied && targetCovered && exclusiveViolations.count === 0;
}

function findMappedIdentity(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  log: LatestSyncLog,
): string | undefined {
  const mapping = database.prepare(`
    SELECT internal_id
    FROM mappings
    WHERE entity_id = ?
      AND system_id = ?
      AND external_id = ?
      AND state = 'MAPPED'
  `).get(
    dependencies.entityId,
    log.system_id,
    log.external_id,
  ) as { internal_id: string } | undefined;

  return mapping?.internal_id;
}

function hasOtherMappedExternalRecord(
  database: Database.Database,
  dependencies: ReconciliationProcessDependencies,
  log: LatestSyncLog,
  internalId: string,
): boolean {
  return database.prepare(`
    SELECT 1
    FROM mappings
    WHERE entity_id = ?
      AND system_id = ?
      AND internal_id = ?
      AND external_id != ?
      AND state = 'MAPPED'
    LIMIT 1
  `).get(
    dependencies.entityId,
    log.system_id,
    internalId,
    log.external_id,
  ) !== undefined;
}

function markSyncLogsState(
  database: Database.Database,
  logs: LatestSyncLog[],
  state: 'MAPPED' | 'PENDING_MANUAL_REVIEW' | 'UNMAPPED',
): void {
  const update = database.prepare(`
    UPDATE sync_logs
    SET reconciliation_state = ?,
        reconciled_at = CASE
          WHEN ? = 'MAPPED' THEN COALESCE(reconciled_at, CURRENT_TIMESTAMP)
          ELSE NULL
        END
    WHERE id = ?
  `);
  for (const log of logs) {
    update.run(state, state, log.id);
  }
}

function validateReconciliationInterval(intervalMs: number): void {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Reconciliation interval must be a positive integer');
  }
}
