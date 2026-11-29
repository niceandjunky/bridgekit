// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import { z } from 'zod';
import type {
  SyncBootstrapPersistence,
  SyncBootstrapRecordOutcome,
  SyncBootstrapReport,
} from '../../../engine/contracts/sync-persistence.js';
import type {
  PersistedSyncLog,
  ReconciliationState,
} from '../../../engine/contracts/reconciliation-persistence.js';
import type { ContractRegistry } from '../../contracts/types.js';
import {
  pollHrEmployees,
  pollLearningEmployees,
  type HrEmployeeSource,
} from '../../hr/sync/employee-polling.js';
import {
  reconcileEmployeeRecords,
} from '../entities/employee-reconciliation.js';
import {
  deriveEmployeeMatchingRules,
  getFullMatchAlternatives,
  matchRecords,
  normaliseIdentityValue,
} from '../entities/employee.js';

const PROCESS_NAME = 'hr-employees-learning';
const SOURCE_SYSTEM_ID = 'system-hr';
const TARGET_SYSTEM_ID = 'system-learning';
const ENTITY_ID = 'entity-employee';

const targetEmployeeSchema = z.object({
  firstName: z.string().trim().min(1),
  lastName: z.string().trim().min(1),
  email: z.email(),
});

export interface RunEmployeeBootstrapOptions {
  appDatabase: SyncBootstrapPersistence;
  hrEmployeeSource: HrEmployeeSource;
  learningEmployeeSource: HrEmployeeSource;
  contractRegistry?: ContractRegistry;
  processName?: string;
  syncRunId?: string;
  allowEmptySnapshot?: boolean;
}

export async function runEmployeeBootstrap(
  options: RunEmployeeBootstrapOptions,
): Promise<SyncBootstrapReport> {
  const database = options.appDatabase;
  const processName = options.processName ?? PROCESS_NAME;
  const syncRunId = options.syncRunId ?? randomUUID();
  const bootstrapRunId = randomUUID();

  database.beginSyncBootstrap({
    bootstrapRunId,
    processName,
    sourceSystemId: SOURCE_SYSTEM_ID,
    targetSystemId: TARGET_SYSTEM_ID,
    entityId: ENTITY_ID,
    syncRunId,
  });

  try {
    await pollHrEmployees({
      appDatabase: database,
      hrEmployeeSource: options.hrEmployeeSource,
      syncRunId,
      allowEmptySnapshot: options.allowEmptySnapshot,
    });
    await pollLearningEmployees({
      appDatabase: database,
      learningEmployeeSource: options.learningEmployeeSource,
      syncRunId,
      allowEmptySnapshot: options.allowEmptySnapshot,
    });

    const sourcePollingRunId = database.getLatestCompletePollingRunId(
      SOURCE_SYSTEM_ID,
      ENTITY_ID,
    );
    const targetPollingRunId = database.getLatestCompletePollingRunId(
      TARGET_SYSTEM_ID,
      ENTITY_ID,
    );
    if (sourcePollingRunId === undefined ||
        targetPollingRunId === undefined) {
      throw new Error(
        'Sync Bootstrap requires complete HR and Learning snapshots',
      );
    }

    const sourceLogs = database.listLatestSyncLogs(
      SOURCE_SYSTEM_ID,
      ENTITY_ID,
    );
    const targetLogs = database.listLatestSyncLogs(
      TARGET_SYSTEM_ID,
      ENTITY_ID,
    );
    await reconcileEmployeeRecords({
      appDatabase: database,
      sourceSystemId: SOURCE_SYSTEM_ID,
      targetSystemId: TARGET_SYSTEM_ID,
      entityId: ENTITY_ID,
      contractRegistry: options.contractRegistry,
      syncPolicy: {
        exclusive: true,
        fullCoverage: false,
      },
    });
    const records = buildBootstrapRecords(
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
    database.completeSyncBootstrap(report);
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (database.open) {
      database.failSyncBootstrap(bootstrapRunId, message);
    }
    throw new Error(`Employee Sync Bootstrap failed: ${message}`, {
      cause: error,
    });
  }
}

function buildBootstrapRecords(
  database: SyncBootstrapPersistence,
  sourceLogs: readonly PersistedSyncLog[],
  targetLogs: readonly PersistedSyncLog[],
  contractRegistry?: ContractRegistry,
): SyncBootstrapRecordOutcome[] {
  const rules = deriveEmployeeMatchingRules(contractRegistry);
  const source = sourceLogs.map(parseLog);
  const target = targetLogs.map(parseLog);
  const duplicateIds = findDuplicateRecordIds(
    [...source, ...target],
    rules,
  );
  const records: SyncBootstrapRecordOutcome[] = [];

  for (const sourceRecord of source) {
    const candidates = target.map((candidate) => ({
      candidate,
      state: matchRecords(sourceRecord.record, candidate.record, rules),
    })).filter(({ state }) => state !== 'UNMAPPED');
    const candidateIds = candidates
      .map(({ candidate }) => candidate.log.external_id)
      .sort();
    if (
      duplicateIds.has(sourceRecord.log.id) ||
      candidates.length > 1 ||
      candidates.some(({ state }) => state === 'PENDING_MANUAL_REVIEW')
    ) {
      records.push(reviewRecord(
        sourceRecord.log,
        candidates.length > 1
          ? 'AMBIGUOUS_MATCH'
          : duplicateIds.has(sourceRecord.log.id)
            ? 'DUPLICATE_IDENTITY_EVIDENCE'
            : 'PARTIAL_MATCH',
        candidateIds,
      ));
      continue;
    }
    const candidate = candidates[0]?.candidate;
    if (candidate === undefined) {
      records.push(targetEmployeeSchema.safeParse(sourceRecord.record).success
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
      continue;
    }
    if (hasMappingConflict(
      database,
      sourceRecord.log,
      candidate.log,
      candidates,
    )) {
      records.push(reviewRecord(
        sourceRecord.log,
        'MAPPING_CONFLICT',
        candidateIds,
      ));
      continue;
    }
    records.push({
      systemId: SOURCE_SYSTEM_ID,
      externalId: sourceRecord.log.external_id,
      outcome: 'AUTO_MATCH',
      reason: 'UNIQUE_FULL_MATCH',
      candidateIds,
    });
  }

  for (const targetRecord of target) {
    const candidates = source.filter((candidate) =>
      matchRecords(candidate.record, targetRecord.record, rules) !==
        'UNMAPPED',
    );
    const candidateIds = candidates.map(
      ({ log }) => log.external_id,
    ).sort();
    const review =
      duplicateIds.has(targetRecord.log.id) ||
      candidates.length > 1 ||
      candidates.some((candidate) =>
        matchRecords(
          candidate.record,
          targetRecord.record,
          rules,
        ) === 'PENDING_MANUAL_REVIEW',
      );
    if (review) {
      records.push(reviewRecord(
        targetRecord.log,
        candidates.length > 1
          ? 'AMBIGUOUS_MATCH'
          : duplicateIds.has(targetRecord.log.id)
            ? 'DUPLICATE_IDENTITY_EVIDENCE'
            : 'PARTIAL_MATCH',
        candidateIds,
      ));
      continue;
    }
    const sourceRecord = candidates[0];
    if (sourceRecord === undefined) {
      records.push({
        systemId: TARGET_SYSTEM_ID,
        externalId: targetRecord.log.external_id,
        outcome: 'UNMANAGED',
        reason: 'TARGET_ONLY',
        candidateIds: [],
      });
      continue;
    }
    records.push({
      systemId: TARGET_SYSTEM_ID,
      externalId: targetRecord.log.external_id,
      outcome: hasMappingConflict(
        database,
        sourceRecord.log,
        targetRecord.log,
        [{ state: 'MAPPED' }],
      )
        ? 'PENDING_MANUAL_REVIEW'
        : 'AUTO_MATCH',
      reason: hasMappingConflict(
        database,
        sourceRecord.log,
        targetRecord.log,
        [{ state: 'MAPPED' }],
      )
        ? 'MAPPING_CONFLICT'
        : 'UNIQUE_FULL_MATCH',
      candidateIds,
    });
  }

  return records.sort(compareBootstrapRecords);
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

function hasMappingConflict(
  database: SyncBootstrapPersistence,
  sourceLog: PersistedSyncLog,
  targetLog: PersistedSyncLog,
  candidates: readonly { state: ReconciliationState }[],
): boolean {
  const sourceIdentity = database.findReconciliationIdentity(
    ENTITY_ID,
    sourceLog,
    'ACTIVE',
  );
  const targetIdentity = database.findReconciliationIdentity(
    ENTITY_ID,
    targetLog,
    'ACTIVE',
  );
  return candidates.some(({ state }) => state === 'PENDING_MANUAL_REVIEW') ||
    (
      sourceIdentity !== undefined &&
      targetIdentity !== undefined &&
      sourceIdentity !== targetIdentity
    ) ||
    (
      sourceIdentity !== undefined &&
      database.hasOtherMappedExternalRecord(
        ENTITY_ID,
        targetLog,
        sourceIdentity,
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
