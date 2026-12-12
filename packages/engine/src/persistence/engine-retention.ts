// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';
import type {
  EngineSyncHistorySemantics,
} from './engine-sync-lifecycle.js';
import {
  classifyEngineTarSyncHistory,
  classifyEngineSyncRunHistory,
  classifyEngineSyncSnapshotHistory,
} from './engine-sync-lifecycle.js';

export interface EngineRetentionPolicy {
  readonly tarRetentionDays: number;
  readonly syncRetentionDays: number;
  readonly referenceTime?: string | Date;
}

export interface EngineRetentionResult {
  readonly tarRecordsDeleted: number;
  readonly syncRecordsDeleted: number;
}

export interface EngineRetentionSelection {
  readonly cutoffAt: string;
}

export type EngineRetentionFlag = unknown;

export type EngineRetentionKind = 'TAR' | 'SYNC_SNAPSHOT' | 'SYNC_RUN';
export type EngineRetentionDisposition =
  | 'DELETE'
  | 'RETAIN'
  | 'INDETERMINATE';
export type EngineRetentionDecisionReason =
  | 'ELIGIBLE'
  | 'NOT_EXPIRED'
  | 'NOT_REPLACEABLE'
  | 'PROTECTED'
  | 'MISSING_FACTS'
  | 'MALFORMED_FACTS'
  | 'UNSUPPORTED_FACTS';
export type EngineRetentionFactIssueReason =
  | 'MISSING'
  | 'MALFORMED'
  | 'UNSUPPORTED';

export interface EngineRetentionFactIssue {
  readonly fact: string;
  readonly reason: EngineRetentionFactIssueReason;
}

export interface EngineRetentionDecision {
  readonly kind: EngineRetentionKind;
  readonly id: string;
  readonly disposition: EngineRetentionDisposition;
  readonly reason: EngineRetentionDecisionReason;
  readonly factIssues: readonly EngineRetentionFactIssue[];
}

export type EngineRetentionObserver = (
  decision: EngineRetentionDecision,
) => void;

export interface EngineTarRetentionCandidate extends Record<string, unknown> {
  readonly id: string;
  readonly expired?: EngineRetentionFlag;
  readonly hasPendingDelivery?: EngineRetentionFlag;
  readonly hasActiveRun?: EngineRetentionFlag;
  readonly hasSnapshot?: EngineRetentionFlag;
  readonly hasBootstrapEvidence?: EngineRetentionFlag;
  readonly hasFailedBootstrap?: EngineRetentionFlag;
  readonly hasActiveBootstrapReview?: EngineRetentionFlag;
  readonly hasSuccessfulBootstrap?: EngineRetentionFlag;
  readonly syncHistory?: EngineSyncHistorySemantics;
}

export interface EngineSyncSnapshotRetentionCandidate
  extends Record<string, unknown> {
  readonly id: string;
  readonly expired: EngineRetentionFlag;
  readonly hasNewerSuccessfulSnapshot: EngineRetentionFlag;
  readonly isRunning?: EngineRetentionFlag;
  readonly hasPendingDelivery?: EngineRetentionFlag;
  readonly hasActiveRun?: EngineRetentionFlag;
  readonly hasOpenReview?: EngineRetentionFlag;
  readonly hasBootstrapEvidence?: EngineRetentionFlag;
  readonly hasFailedBootstrap?: EngineRetentionFlag;
  readonly hasActiveBootstrapReview?: EngineRetentionFlag;
  readonly hasSuccessfulBootstrap?: EngineRetentionFlag;
  readonly hasOpenBootstrapReview?: EngineRetentionFlag;
  readonly hasActiveSchedule?: EngineRetentionFlag;
  readonly hasDesiredProjectionReference?: EngineRetentionFlag;
}

export interface EngineSyncRunRetentionCandidate extends Record<string, unknown> {
  readonly id: string;
  readonly expired: EngineRetentionFlag;
  readonly hasActiveSchedule?: EngineRetentionFlag;
  readonly hasSnapshot?: EngineRetentionFlag;
  readonly hasPendingDelivery?: EngineRetentionFlag;
  readonly hasBootstrapEvidence?: EngineRetentionFlag;
  readonly hasFailedBootstrap?: EngineRetentionFlag;
  readonly hasActiveBootstrapReview?: EngineRetentionFlag;
  readonly hasSuccessfulBootstrap?: EngineRetentionFlag;
}

export interface SyncEngineRetention {
  cleanupTar(policy: EngineRetentionPolicy): number;
  cleanupSync(policy: EngineRetentionPolicy): number;
  cleanup(policy: EngineRetentionPolicy): EngineRetentionResult;
}

export interface AsyncEngineRetention {
  cleanupTar(policy: EngineRetentionPolicy): Promise<number>;
  cleanupSync(policy: EngineRetentionPolicy): Promise<number>;
  cleanup(policy: EngineRetentionPolicy): Promise<EngineRetentionResult>;
}

type EngineRetentionPersistenceMode = 'sync' | 'async';

type EngineRetentionPersistenceResult<
  Mode extends EngineRetentionPersistenceMode,
  Result,
> = Mode extends 'async' ? Result | Promise<Result> : Result;

export interface EngineRetentionTarTransactionEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  loadCandidates(
    selection: EngineRetentionSelection,
  ): EngineRetentionPersistenceResult<
    Mode,
    readonly EngineTarRetentionCandidate[]
  >;
  deleteResults(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteDeliveryAttempts(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteActions(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteCompletedSyncRuns(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteTriggers(
    triggerIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
}

export interface EngineRetentionSyncTransactionEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  loadSnapshotCandidates(
    selection: EngineRetentionSelection,
  ): EngineRetentionPersistenceResult<
    Mode,
    readonly EngineSyncSnapshotRetentionCandidate[]
  >;
  deleteSnapshotLogs(
    pollingRunIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  deleteSnapshots(
    pollingRunIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
  loadRunCandidates(
    selection: EngineRetentionSelection,
  ): EngineRetentionPersistenceResult<
    Mode,
    readonly EngineSyncRunRetentionCandidate[]
  >;
  deleteRuns(
    syncRunIds: readonly string[],
  ): EngineRetentionPersistenceResult<Mode, number>;
}

export interface EngineRetentionTarPersistenceEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  transaction<Result>(
    operation: (
      transaction: EngineRetentionTarTransactionEffects<Mode>,
    ) => EngineRetentionPersistenceResult<Mode, Result>,
  ): EngineRetentionPersistenceResult<Mode, Result>;
}

export interface EngineRetentionSyncPersistenceEffects<
  Mode extends EngineRetentionPersistenceMode,
> {
  transaction<Result>(
    operation: (
      transaction: EngineRetentionSyncTransactionEffects<Mode>,
    ) => EngineRetentionPersistenceResult<Mode, Result>,
  ): EngineRetentionPersistenceResult<Mode, Result>;
}

export interface SyncEngineRetentionPersistenceEffects {
  readonly mode: 'sync';
  readonly tar: EngineRetentionTarPersistenceEffects<'sync'>;
  readonly sync: EngineRetentionSyncPersistenceEffects<'sync'>;
}

export interface AsyncEngineRetentionPersistenceEffects {
  readonly mode: 'async';
  readonly tar: EngineRetentionTarPersistenceEffects<'async'>;
  readonly sync: EngineRetentionSyncPersistenceEffects<'async'>;
}

export interface SyncEngineRetentionAdapter {
  readonly effects:
    | SyncEngineRetentionPersistenceEffects
    | (() => SyncEngineRetentionPersistenceEffects);
  readonly observe?: EngineRetentionObserver;
}

export interface AsyncEngineRetentionAdapter {
  readonly effects:
    | AsyncEngineRetentionPersistenceEffects
    | (() => AsyncEngineRetentionPersistenceEffects);
  readonly observe?: EngineRetentionObserver;
}

const ENGINE_RETENTION_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-retention-registration',
);

type EngineRetentionRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineRetentionAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineRetentionAdapter;
    };

type EngineRetentionRegisteredHost = {
  [key: symbol]: EngineRetentionRegistration | undefined;
};

const engineRetentionFactSchema = z.union([
  z.boolean(),
  z.literal(0),
  z.literal(1),
  z.literal('0'),
  z.literal('1'),
  z.literal('true'),
  z.literal('false'),
]).transform((value) =>
  value === true || value === 1 || value === '1' || value === 'true'
);

const engineSyncHistorySchema = z.object({
  classification: z.enum([
    'CURRENT',
    'FAILED_RECOVERABLE',
    'HISTORICAL',
    'ACTIVE_REVIEW',
    'ACTIVATING',
    'SUCCESSFUL',
  ]),
  protected: z.boolean(),
}).passthrough().refine(
  (history) => isSupportedEngineSyncHistorySemantics(
    history.classification,
    history.protected,
  ),
);

export function registerSyncEngineRetention(
  host: object,
  adapter: SyncEngineRetentionAdapter,
): SyncEngineRetention {
  registerEngineRetention(host, { kind: 'sync', adapter });
  return createSyncEngineRetention(adapter);
}

export function registerAsyncEngineRetention(
  host: object,
  adapter: AsyncEngineRetentionAdapter,
): AsyncEngineRetention {
  registerEngineRetention(host, { kind: 'async', adapter });
  return createAsyncEngineRetention(adapter);
}

export function getSyncEngineRetention(
  host: AppPersistence,
): SyncEngineRetention {
  const registration = getEngineRetentionRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine retention is not registered');
  }
  return createSyncEngineRetention(registration.adapter);
}

export function getAsyncEngineRetention(
  host: AsyncAppPersistence | AsyncAppPersistenceTransaction,
): AsyncEngineRetention {
  const registration = getEngineRetentionRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine retention is not registered');
  }
  return createAsyncEngineRetention(registration.adapter);
}

export function createSyncEngineRetention(
  adapter: SyncEngineRetentionAdapter,
): SyncEngineRetention {
  return {
    cleanupTar: (policy) => {
      const selection = createEngineRetentionSelections(policy).tar;
      return assertSyncEngineRetentionResult(
        executeEngineRetentionTarCleanup(adapter, selection),
      );
    },
    cleanupSync: (policy) => {
      const selection = createEngineRetentionSelections(policy).sync;
      return assertSyncEngineRetentionResult(
        executeEngineRetentionSyncCleanup(adapter, selection),
      );
    },
    cleanup: (policy) => {
      const selections = createEngineRetentionSelections(policy);
      return assertSyncEngineRetentionResult(
        createEngineRetentionCleanupResult(adapter, selections),
      );
    },
  };
}

export function createAsyncEngineRetention(
  adapter: AsyncEngineRetentionAdapter,
): AsyncEngineRetention {
  return {
    cleanupTar: async (policy) => {
      const selection = createEngineRetentionSelections(policy).tar;
      return executeEngineRetentionTarCleanup(adapter, selection);
    },
    cleanupSync: async (policy) => {
      const selection = createEngineRetentionSelections(policy).sync;
      return executeEngineRetentionSyncCleanup(adapter, selection);
    },
    cleanup: async (policy) =>
      createEngineRetentionCleanupResult(
        adapter,
        createEngineRetentionSelections(policy),
      ),
  };
}

type EngineRetentionDeletedCount = number | Promise<number>;

export function createEngineRetentionSelection(
  retentionDays: number,
  referenceTime: string | Date = new Date(),
): EngineRetentionSelection {
  const referenceTimestamp = new Date(referenceTime).getTime();
  if (!Number.isFinite(referenceTimestamp)) {
    throw new Error('Engine retention requires a valid reference time');
  }
  return {
    cutoffAt: new Date(
      referenceTimestamp - retentionDays * 24 * 60 * 60 * 1000,
    ).toISOString(),
  };
}

export function selectEngineTarRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
  observe?: EngineRetentionObserver,
): string[] {
  return candidates
    .map(classifyEngineTarRetentionCandidate)
    .map((decision) => observeEngineRetentionDecision(decision, observe))
    .filter((decision) => decision.disposition === 'DELETE')
    .map(({ id }) => id);
}

export function classifyEngineTarRetentionCandidate(
  candidate: EngineRetentionCandidateRow,
): EngineRetentionDecision {
  const normalized = normalizeRetentionFacts(candidate, [
    'expired',
    'hasPendingDelivery',
  ]);
  const syncHistory = retentionCandidateSyncHistoryDecision(candidate);
  const issues = [
    ...normalized.issues,
    ...syncHistory.issues,
  ];
  const indeterminate = indeterminateRetentionDecision(
    'TAR',
    candidate.id,
    issues,
  );
  if (indeterminate) return indeterminate;
  if (!normalized.facts.expired) {
    return retentionDecision('TAR', candidate.id, 'RETAIN', 'NOT_EXPIRED');
  }
  if (
    normalized.facts.hasPendingDelivery
    || syncHistory.history?.protected
  ) {
    return retentionDecision('TAR', candidate.id, 'RETAIN', 'PROTECTED');
  }
  return retentionDecision('TAR', candidate.id, 'DELETE', 'ELIGIBLE');
}

export function classifyEngineSyncSnapshotRetentionCandidate(
  candidate: EngineRetentionCandidateRow,
): EngineRetentionDecision {
  const normalized = normalizeRetentionFacts(candidate, [
    'expired',
    'hasNewerSuccessfulSnapshot',
    'isRunning',
    'hasPendingDelivery',
    'hasActiveRun',
    'hasOpenReview',
    'hasBootstrapEvidence',
    'hasFailedBootstrap',
    'hasActiveBootstrapReview',
    'hasSuccessfulBootstrap',
    'hasOpenBootstrapReview',
    'hasActiveSchedule',
    'hasDesiredProjectionReference',
  ]);
  const indeterminate = indeterminateRetentionDecision(
    'SYNC_SNAPSHOT',
    candidate.id,
    normalized.issues,
  );
  if (indeterminate) return indeterminate;
  if (!normalized.facts.expired) {
    return retentionDecision(
      'SYNC_SNAPSHOT',
      candidate.id,
      'RETAIN',
      'NOT_EXPIRED',
    );
  }
  if (!normalized.facts.hasNewerSuccessfulSnapshot) {
    return retentionDecision(
      'SYNC_SNAPSHOT',
      candidate.id,
      'RETAIN',
      'NOT_REPLACEABLE',
    );
  }
  if (classifyEngineSyncSnapshotHistory(normalized.facts).protected) {
    return retentionDecision(
      'SYNC_SNAPSHOT',
      candidate.id,
      'RETAIN',
      'PROTECTED',
    );
  }
  return retentionDecision(
    'SYNC_SNAPSHOT',
    candidate.id,
    'DELETE',
    'ELIGIBLE',
  );
}

export function classifyEngineSyncRunRetentionCandidate(
  candidate: EngineRetentionCandidateRow,
): EngineRetentionDecision {
  const normalized = normalizeRetentionFacts(candidate, [
    'expired',
    'hasActiveSchedule',
    'hasSnapshot',
    'hasPendingDelivery',
    'hasBootstrapEvidence',
    'hasFailedBootstrap',
    'hasActiveBootstrapReview',
    'hasSuccessfulBootstrap',
  ]);
  const indeterminate = indeterminateRetentionDecision(
    'SYNC_RUN',
    candidate.id,
    normalized.issues,
  );
  if (indeterminate) return indeterminate;
  if (!normalized.facts.expired) {
    return retentionDecision(
      'SYNC_RUN',
      candidate.id,
      'RETAIN',
      'NOT_EXPIRED',
    );
  }
  if (classifyEngineSyncRunHistory(normalized.facts).protected) {
    return retentionDecision(
      'SYNC_RUN',
      candidate.id,
      'RETAIN',
      'PROTECTED',
    );
  }
  return retentionDecision(
    'SYNC_RUN',
    candidate.id,
    'DELETE',
    'ELIGIBLE',
  );
}

export function selectEngineSyncSnapshotRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
  observe?: EngineRetentionObserver,
): string[] {
  return candidates
    .map(classifyEngineSyncSnapshotRetentionCandidate)
    .map((decision) => observeEngineRetentionDecision(decision, observe))
    .filter((decision) => decision.disposition === 'DELETE')
    .map(({ id }) => id);
}

export function selectEngineSyncRunRetentionIds(
  candidates: readonly EngineRetentionCandidateRow[],
  observe?: EngineRetentionObserver,
): string[] {
  return candidates
    .map(classifyEngineSyncRunRetentionCandidate)
    .map((decision) => observeEngineRetentionDecision(decision, observe))
    .filter((decision) => decision.disposition === 'DELETE')
    .map(({ id }) => id);
}

function createEngineRetentionSelections(
  policy: EngineRetentionPolicy,
): {
  readonly tar: EngineRetentionSelection;
  readonly sync: EngineRetentionSelection;
} {
  const referenceTime = policy.referenceTime ?? new Date();
  return {
    tar: createEngineRetentionSelection(
      policy.tarRetentionDays,
      referenceTime,
    ),
    sync: createEngineRetentionSelection(
      policy.syncRetentionDays,
      referenceTime,
    ),
  };
}

function createEngineRetentionCleanupResult(
  adapter: SyncEngineRetentionAdapter | AsyncEngineRetentionAdapter,
  selections: {
    readonly tar: EngineRetentionSelection;
    readonly sync: EngineRetentionSelection;
  },
): EngineRetentionResult | Promise<EngineRetentionResult> {
  return mapMaybePromise(
    executeEngineRetentionSyncCleanup(adapter, selections.sync),
    (syncRecordsDeleted) => mapMaybePromise(
      executeEngineRetentionTarCleanup(adapter, selections.tar),
      (tarRecordsDeleted) => ({
        tarRecordsDeleted,
        syncRecordsDeleted,
      }),
    ),
  );
}

function executeEngineRetentionTarCleanup(
  adapter: SyncEngineRetentionAdapter | AsyncEngineRetentionAdapter,
  selection: EngineRetentionSelection,
): EngineRetentionDeletedCount {
  const effects = resolveEngineRetentionEffects(adapter.effects);
  return effects.tar.transaction((transaction) =>
    mapMaybePromise(
      transaction.loadCandidates(selection),
      (candidates) => {
        const ids = selectEngineTarRetentionIds(
          candidates,
          adapter.observe,
        );
        if (ids.length === 0) return 0;
        return mapMaybePromise(
          transaction.deleteResults(ids),
          () => mapMaybePromise(
            transaction.deleteDeliveryAttempts(ids),
            () => mapMaybePromise(
              transaction.deleteActions(ids),
              () => mapMaybePromise(
                transaction.deleteCompletedSyncRuns(ids),
                () => transaction.deleteTriggers(ids),
              ),
            ),
          ),
        );
      },
    ),
  );
}

function executeEngineRetentionSyncCleanup(
  adapter: SyncEngineRetentionAdapter | AsyncEngineRetentionAdapter,
  selection: EngineRetentionSelection,
): EngineRetentionDeletedCount {
  const effects = resolveEngineRetentionEffects(adapter.effects);
  return effects.sync.transaction((transaction) =>
    mapMaybePromise(
      transaction.loadSnapshotCandidates(selection),
      (snapshotCandidates) => {
        const snapshotIds =
          selectEngineSyncSnapshotRetentionIds(
            snapshotCandidates,
            adapter.observe,
          );
        return mapMaybePromise(
          deleteEngineRetentionSnapshotLogs(transaction, snapshotIds),
          (deletedLogs) => mapMaybePromise(
            deleteEngineRetentionSnapshots(transaction, snapshotIds),
            (deletedSnapshots) => mapMaybePromise(
              transaction.loadRunCandidates(selection),
              (runCandidates) => {
                const runIds =
                  selectEngineSyncRunRetentionIds(
                    runCandidates,
                    adapter.observe,
                  );
                return mapMaybePromise(
                  deleteEngineRetentionRuns(transaction, runIds),
                  (deletedRuns) =>
                    deletedLogs + deletedSnapshots + deletedRuns,
                );
              },
            ),
          ),
        );
      },
    ),
  );
}

function deleteEngineRetentionSnapshotLogs(
  transaction:
    | EngineRetentionSyncTransactionEffects<'sync'>
    | EngineRetentionSyncTransactionEffects<'async'>,
  pollingRunIds: readonly string[],
): EngineRetentionDeletedCount {
  return pollingRunIds.length === 0
    ? 0
    : transaction.deleteSnapshotLogs(pollingRunIds);
}

function deleteEngineRetentionSnapshots(
  transaction:
    | EngineRetentionSyncTransactionEffects<'sync'>
    | EngineRetentionSyncTransactionEffects<'async'>,
  pollingRunIds: readonly string[],
): EngineRetentionDeletedCount {
  return pollingRunIds.length === 0
    ? 0
    : transaction.deleteSnapshots(pollingRunIds);
}

function deleteEngineRetentionRuns(
  transaction:
    | EngineRetentionSyncTransactionEffects<'sync'>
    | EngineRetentionSyncTransactionEffects<'async'>,
  syncRunIds: readonly string[],
): EngineRetentionDeletedCount {
  return syncRunIds.length === 0
    ? 0
    : transaction.deleteRuns(syncRunIds);
}

function resolveEngineRetentionEffects<Effects>(
  effects: Effects | (() => Effects),
): Effects {
  return typeof effects === 'function' ? effects() : effects;
}

function assertSyncEngineRetentionResult<Result>(
  result: Result | Promise<Result>,
): Result {
  if (isPromiseLike(result)) {
    throw new Error('Synchronous Engine retention returned a Promise');
  }
  return result;
}

function retentionCandidateSyncHistoryDecision(
  candidate: Record<string, unknown>,
): {
  readonly history: EngineSyncHistorySemantics | undefined;
  readonly issues: readonly EngineRetentionFactIssue[];
} {
  const historyValue = retentionCandidateFact(candidate, 'syncHistory');
  if (historyValue !== undefined) {
    const parsed = engineSyncHistorySchema.safeParse(historyValue);
    if (parsed.success) {
      return {
        history: parsed.data,
        issues: [],
      };
    }
    return {
      history: undefined,
      issues: [{
        fact: 'syncHistory',
        reason: typeof historyValue === 'object' && historyValue !== null
          ? 'UNSUPPORTED'
          : 'MALFORMED',
      }],
    };
  }
  const normalized = normalizeRetentionFacts(candidate, [
    'hasActiveRun',
    'hasSnapshot',
    'hasBootstrapEvidence',
    'hasFailedBootstrap',
    'hasActiveBootstrapReview',
    'hasSuccessfulBootstrap',
  ]);
  if (normalized.issues.length > 0) {
    return { history: undefined, issues: normalized.issues };
  }
  return {
    history: classifyEngineTarSyncHistory(normalized.facts),
    issues: [],
  };
}

function isSupportedEngineSyncHistorySemantics(
  classification: string,
  protectedHistory: boolean,
): boolean {
  return (
    classification === 'HISTORICAL' && !protectedHistory
  ) || (
    (
      classification === 'CURRENT'
      || classification === 'FAILED_RECOVERABLE'
      || classification === 'ACTIVE_REVIEW'
      || classification === 'ACTIVATING'
      || classification === 'SUCCESSFUL'
    )
    && protectedHistory
  );
}

type EngineRetentionCandidateRow =
  & { readonly id: string }
  & Record<string, unknown>;

function normalizeRetentionFacts(
  candidate: Record<string, unknown>,
  keys: readonly string[],
): {
  readonly facts: Record<string, boolean>;
  readonly issues: readonly EngineRetentionFactIssue[];
} {
  const facts: Record<string, boolean> = {};
  const issues: EngineRetentionFactIssue[] = [];
  for (const fact of keys) {
    const value = retentionCandidateFact(candidate, fact);
    if (value === undefined) {
      issues.push({ fact, reason: 'MISSING' });
    } else {
      const parsed = engineRetentionFactSchema.safeParse(value);
      if (parsed.success) {
        facts[fact] = parsed.data;
      } else {
        issues.push({
          fact,
          reason: typeof value === 'object' || value === null
            ? 'MALFORMED'
            : 'UNSUPPORTED',
        });
      }
    }
  }
  return { facts, issues };
}

function retentionCandidateFact(
  candidate: Record<string, unknown>,
  key: string,
): unknown {
  if (Object.hasOwn(candidate, key)) return candidate[key];
  const normalizedKey = key.toLowerCase();
  return Object.hasOwn(candidate, normalizedKey)
    ? candidate[normalizedKey]
    : undefined;
}

function indeterminateRetentionDecision(
  kind: EngineRetentionKind,
  id: string,
  factIssues: readonly EngineRetentionFactIssue[],
): EngineRetentionDecision | undefined {
  if (factIssues.length === 0) return undefined;
  let reason: EngineRetentionDecisionReason = 'MISSING_FACTS';
  if (factIssues.some((issue) => issue.reason === 'UNSUPPORTED')) {
    reason = 'UNSUPPORTED_FACTS';
  } else if (factIssues.some((issue) => issue.reason === 'MALFORMED')) {
    reason = 'MALFORMED_FACTS';
  }
  return retentionDecision(
    kind,
    id,
    'INDETERMINATE',
    reason,
    factIssues,
  );
}

function retentionDecision(
  kind: EngineRetentionKind,
  id: string,
  disposition: EngineRetentionDisposition,
  reason: EngineRetentionDecisionReason,
  factIssues: readonly EngineRetentionFactIssue[] = [],
): EngineRetentionDecision {
  return { kind, id, disposition, reason, factIssues };
}

function observeEngineRetentionDecision(
  decision: EngineRetentionDecision,
  observe?: EngineRetentionObserver,
): EngineRetentionDecision {
  if (decision.disposition !== 'DELETE') observe?.(decision);
  return decision;
}

function mapMaybePromise<Value, Result>(
  value: Value | Promise<Value>,
  operation: (value: Value) => Result | Promise<Result>,
): Result | Promise<Result> {
  return isPromiseLike(value)
    ? Promise.resolve(value).then(operation)
    : operation(value);
}

function isPromiseLike<Value>(
  value: Value | Promise<Value>,
): value is Promise<Value> {
  return typeof value === 'object'
    && value !== null
    && typeof Reflect.get(value, 'then') === 'function';
}

function registerEngineRetention(
  host: object,
  registration: EngineRetentionRegistration,
): void {
  Object.defineProperty(host, ENGINE_RETENTION_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineRetentionRegistration(
  host: object,
): EngineRetentionRegistration | undefined {
  return (host as EngineRetentionRegisteredHost)[ENGINE_RETENTION_REGISTRATION];
}
