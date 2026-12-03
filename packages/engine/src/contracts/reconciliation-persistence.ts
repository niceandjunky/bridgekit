// SPDX-License-Identifier: Apache-2.0
export type ReconciliationState =
  | 'UNMAPPED'
  | 'PENDING_MANUAL_REVIEW'
  | 'MAPPED';

export interface PersistedSyncLog {
  id: string;
  system_id: string;
  external_id: string;
  identifier: string | null;
  payload: string;
  transfer_projection: string;
  observation_metadata?: string | null;
  polling_run_id: string;
}

export interface ReconciliationMappingUpdate {
  log: PersistedSyncLog;
  internalId: string;
  state: ReconciliationState;
}

export interface ReconciliationDesiredProjection {
  log: PersistedSyncLog;
  internalId: string;
  targetSystemId: string;
  projection: Readonly<Record<string, unknown>>;
  deliveredProjection?: Readonly<Record<string, unknown>>;
  sourcePresent: boolean;
  desireGeneration?: number;
}

export interface ReconciliationEvidencePersistence {
  listLatestSyncLogs(systemId: string, entityId: string): PersistedSyncLog[];
  findReconciliationIdentity(
    entityId: string,
    log: PersistedSyncLog,
    state: ReconciliationState | 'ACTIVE' | 'ARCHIVED',
  ): string | undefined;
  hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean;
}

export interface ReconciliationPersistence
  extends ReconciliationEvidencePersistence {
  transaction<T>(operation: () => T): () => T;
  beginReconciliationRun(
    runId: string,
    sourceSystemId: string,
    targetSystemId: string,
    entityId: string,
  ): void;
  upsertReconciliationMapping(
    entityId: string,
    mapping: ReconciliationMappingUpdate,
  ): void;
  upsertDesiredProjection(
    entityId: string,
    desired: ReconciliationDesiredProjection,
  ): void;
  replaceReconciliationMapping(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): void;
  archiveSupersededReconciliationMappings(
    entityId: string,
    logs: readonly PersistedSyncLog[],
    desiredMappings: ReadonlyMap<
      string,
      readonly ReconciliationMappingUpdate[]
    >,
    outcomes: ReadonlyMap<string, ReconciliationState>,
  ): void;
  countExclusiveMappingViolations(entityId: string): number;
  hasOtherMappedExternalRecord(
    entityId: string,
    log: PersistedSyncLog,
    internalId: string,
  ): boolean;
  markSyncLogsState(
    logs: readonly PersistedSyncLog[],
    state: ReconciliationState,
  ): void;
  completeReconciliationRun(
    runId: string,
    result: {
      matchedCount: number;
      unmappedCount: number;
      pendingManualReviewCount: number;
      status: 'SUCCESS' | 'PARTIAL';
      policySatisfied: boolean;
    },
  ): void;
  failReconciliationRun(runId: string, message: string): void;
  getLatestCompletePollingRunId(
    systemId: string,
    entityId: string,
  ): string | undefined;
  markDesiredProjectionsAbsent(
    entityId: string,
    sourceSystemId: string,
    targetSystemId: string,
    pollingRunId: string,
    presentExternalIds: readonly string[],
  ): void;
}
