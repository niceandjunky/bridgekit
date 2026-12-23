// SPDX-License-Identifier: Apache-2.0
import type {
  AcquirePollingInput,
  PollingRecord,
  SyncPersistencePollingResult,
  NormalizedPollingDiagnostic,
} from '../contracts/sync-persistence.js';
import {
  PollingRetryError,
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import type {
  SyncPollingEvidenceStorageSnapshot,
  SyncPollingPublicationStorageSnapshot,
} from './sync-storage-capabilities.js';
import { calculateRetrySchedule } from '../retry-policy.js';

export type EnginePollingEvidenceRecord =
  SyncPollingEvidenceStorageSnapshot;

export function assertEnginePollingEvidence(input: {
  readonly pollingRunId: string;
  readonly systemId: string;
  readonly entityId: string;
  readonly syncRunId: string;
  readonly records: readonly PollingRecord[];
  readonly persisted: readonly EnginePollingEvidenceRecord[];
}): void {
  const expected = new Map(
    input.records.map((record) => [record.id, record.externalId]),
  );
  const complete = input.persisted.length === expected.size &&
    input.persisted.every((record) =>
      record.pollingRunId === input.pollingRunId &&
      record.systemId === input.systemId &&
      record.entityId === input.entityId &&
      record.syncRunId === input.syncRunId &&
      expected.get(record.id) === record.externalId);
  if (!complete) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `Poll Run ${input.pollingRunId} lacks complete snapshot evidence`,
    );
  }
}

export function assertEnginePersistedPollingEvidence(input: {
  readonly pollingRunId: string;
  readonly systemId: string;
  readonly entityId: string;
  readonly syncRunId: string;
  readonly recordCount: number;
  readonly persisted: readonly EnginePollingEvidenceRecord[];
}): void {
  const recordIds = new Set<string>();
  const externalIds = new Set<string>();
  const complete = input.persisted.length === input.recordCount &&
    input.persisted.every((record) => {
      const unique = !recordIds.has(record.id) &&
        !externalIds.has(record.externalId);
      recordIds.add(record.id);
      externalIds.add(record.externalId);
      return unique &&
        record.pollingRunId === input.pollingRunId &&
        record.systemId === input.systemId &&
        record.entityId === input.entityId &&
        record.syncRunId === input.syncRunId;
    });
  if (!complete) {
    throw new SyncPersistenceCommandError(
      'CORRUPT_STATE',
      `Poll Run ${input.pollingRunId} lacks complete snapshot evidence`,
    );
  }
}

type EnginePollingPersistenceMethod<Result> = Result | Promise<Result>;

export interface EnginePollingPersistenceEffects {
  getPollingProgress?(
    pollingRunId: string,
  ): EnginePollingPersistenceMethod<{
    checkpoint: unknown;
    records: readonly PollingRecord[];
    nextPageIndex: number;
    terminal: boolean;
    attemptCount: number;
    diagnostic?: NormalizedPollingDiagnostic;
    nextAttemptAt?: string;
  }>;
  stagePollingPage?(
    pollingRunId: string,
    pageIndex: number,
    checkpointBefore: unknown,
    checkpointAfter: unknown,
    records: readonly PollingRecord[],
  ): EnginePollingPersistenceMethod<void>;
  getCompletedPollingRun(
    systemId: string,
    entityId: string,
    syncRunId: string,
  ): EnginePollingPersistenceMethod<
    { pollingRunId: string; recordCount: number } | undefined
  >;
  listPollingEvidence(
    pollingRunId: string,
  ): EnginePollingPersistenceMethod<
    readonly EnginePollingEvidenceRecord[]
  >;
  ensurePollingEntities(
    system: AcquirePollingInput['system'],
    entity: AcquirePollingInput['entity'],
  ): EnginePollingPersistenceMethod<void>;
  beginPollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
  ): EnginePollingPersistenceMethod<void>;
  completePollingRun(
    pollingRunId: string,
    systemId: string,
    entityId: string,
    syncRunId: string,
    records: readonly PollingRecord[],
    options?: { preserveMappings?: boolean },
    verifyPublication?: (
      publication: SyncPollingPublicationStorageSnapshot,
    ) => void,
  ): EnginePollingPersistenceMethod<SyncPollingPublicationStorageSnapshot>;
  failPollingRun(
    pollingRunId: string,
    message: string,
  ): EnginePollingPersistenceMethod<void>;
  retryPollingRun(
    pollingRunId: string,
    diagnostic: NormalizedPollingDiagnostic,
    message: string,
    nextAttemptAt: string | null,
  ): EnginePollingPersistenceMethod<void>;
  pollingResult(
    kind: SyncPersistencePollingResult['kind'],
    pollingRunId: string,
  ): EnginePollingPersistenceMethod<SyncPersistencePollingResult>;
}

export async function acquireEnginePolling(
  input: AcquirePollingInput,
  effects: EnginePollingPersistenceEffects,
): Promise<SyncPersistencePollingResult> {
  let pollingRunIdToFail: string | undefined;
  let retryAttempt = 1;
  try {
    const completed = await effects.getCompletedPollingRun(
      input.system.id,
      input.entity.id,
      input.syncRunId,
    );
    if (completed !== undefined) {
      pollingRunIdToFail = completed.pollingRunId;
      const persisted = await effects.listPollingEvidence(
        completed.pollingRunId,
      );
      assertEnginePersistedPollingEvidence({
        pollingRunId: completed.pollingRunId,
        systemId: input.system.id,
        entityId: input.entity.id,
        syncRunId: input.syncRunId,
        recordCount: completed.recordCount,
        persisted,
      });
      const result = await effects.pollingResult(
        'COMPLETE_POLLING',
        completed.pollingRunId,
      );
      if (
        result.occurrenceId !== completed.pollingRunId ||
        result.state !== 'SUCCESS' ||
        result.recordCount !== completed.recordCount
      ) {
        throw new SyncPersistenceCommandError(
          'CORRUPT_STATE',
          `Poll Run ${completed.pollingRunId} did not retain ` +
            'complete evidence',
        );
      }
      pollingRunIdToFail = undefined;
      return result;
    }

    await effects.ensurePollingEntities(input.system, input.entity);
    await effects.beginPollingRun(
      input.pollingRunId,
      input.system.id,
      input.entity.id,
    );
    pollingRunIdToFail = input.pollingRunId;
    const progress = await effects.getPollingProgress?.(
      input.pollingRunId,
    );
    retryAttempt = (progress?.attemptCount ?? 0) + 1;
    if (
      progress?.nextAttemptAt !== undefined
      && progress.diagnostic?.classification === 'retryable'
      && Date.parse(progress.nextAttemptAt) > Date.now()
    ) {
      throw new PollingRetryError(
        progress.diagnostic,
        progress.diagnostic.reason ?? 'Polling retry is not yet due',
        true,
      );
    }
    const records = input.loadPage === undefined
      ? await input.loadRecords()
      : await loadPollingPages(
          input.loadPage,
          progress,
          async (pageIndex, checkpointBefore, checkpointAfter, pageRecords) => {
            await effects.stagePollingPage?.(
              input.pollingRunId,
              pageIndex,
              checkpointBefore,
              checkpointAfter,
              pageRecords,
            );
          },
        );
    assertEnginePollingRecords(input, records);
    const publication = await effects.completePollingRun(
      input.pollingRunId,
      input.system.id,
      input.entity.id,
      input.syncRunId,
      records,
      input.preserveMappings === undefined
        ? undefined
        : { preserveMappings: input.preserveMappings },
      (publication) => {
        if (publication.pollingRunId === input.pollingRunId) {
          assertEnginePollingEvidence({
            pollingRunId: publication.pollingRunId,
            systemId: input.system.id,
            entityId: input.entity.id,
            syncRunId: input.syncRunId,
            records,
            persisted: publication.evidence,
          });
        }
      },
    );
    const pollingRunId = publication.pollingRunId;
    const result = await effects.pollingResult(
      'COMPLETE_POLLING',
      pollingRunId,
    );
    if (pollingRunId !== input.pollingRunId) {
      await effects.failPollingRun(
        input.pollingRunId,
        `${input.failureName}: Sync Run ${input.syncRunId} already ` +
          `published Poll Run ${pollingRunId}`,
      );
      return result;
    }
    if (
      result.occurrenceId !== input.pollingRunId ||
      result.state !== 'SUCCESS' ||
      result.recordCount !== records.length
    ) {
      throw new SyncPersistenceCommandError(
        'CORRUPT_STATE',
        `Poll Run ${input.pollingRunId} did not publish complete evidence`,
      );
    }
    pollingRunIdToFail = undefined;
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const failure = `${input.failureName}: ${message}`;
    if (pollingRunIdToFail !== undefined) {
      try {
        if (error instanceof PollingRetryError) {
          if (!error.alreadyRecorded) {
            const retry = normalizedPollingRetry(
              error.diagnostic,
              retryAttempt,
            );
            await effects.retryPollingRun(
              pollingRunIdToFail,
              retry,
              failure,
              retry.nextAttemptAt ?? null,
            );
          }
        } else {
          await effects.failPollingRun(pollingRunIdToFail, failure);
        }
      } catch (loggingError) {
        const loggingMessage = loggingError instanceof Error
          ? loggingError.message
          : String(loggingError);
        throw new Error(
          `${failure}; polling failure logging failed: ${loggingMessage}`,
          { cause: loggingError },
        );
      }
    }
    throw new Error(failure, { cause: error });
  }
}

function assertEnginePollingRecords(
  input: AcquirePollingInput,
  records: readonly PollingRecord[],
): void {
  if (records.length === 0 && input.allowEmptySnapshot !== true) {
    throw new Error(input.emptySnapshotMessage);
  }
  const externalIds = new Set<string>();
  const recordIds = new Set<string>();
  for (const record of records) {
    if (externalIds.has(record.externalId)) {
      throw new Error(`Duplicate source external ID: ${record.externalId}`);
    }
    if (recordIds.has(record.id)) {
      throw new Error(`Duplicate Sync Log evidence ID: ${record.id}`);
    }
    externalIds.add(record.externalId);
    recordIds.add(record.id);
  }
}

async function loadPollingPages(
  loadPage: (
    checkpoint?: unknown,
  ) => Promise<import('../contracts/sync-persistence.js').PollingPage>,
  progress:
    | {
        checkpoint: unknown;
        records: readonly PollingRecord[];
        nextPageIndex: number;
        terminal: boolean;
        diagnostic?: NormalizedPollingDiagnostic;
        nextAttemptAt?: string;
      }
    | undefined,
  stage: (
    pageIndex: number,
    checkpointBefore: unknown,
    checkpointAfter: unknown,
    records: readonly PollingRecord[],
  ) => Promise<void>,
): Promise<readonly PollingRecord[]> {
  const records: PollingRecord[] = [...(progress?.records ?? [])];
  if (progress?.terminal === true) {
    return records;
  }
  let checkpoint: unknown = progress?.checkpoint;
  const seenCheckpoints = new Set<string>();
  let pageIndex = progress?.nextPageIndex ?? 0;

  while (true) {
    const page = await loadPage(checkpoint);
    if (page.diagnostics?.classification === 'terminal') {
      throw new Error(
        page.diagnostics.reason ?? 'Polling page failed',
      );
    }
    if (page.diagnostics?.classification === 'retryable') {
      throw new PollingRetryError(page.diagnostics);
    }
    records.push(...page.records);
    await stage(
      pageIndex,
      checkpoint,
      page.nextCheckpoint,
      page.records,
    );
    pageIndex += 1;
    if (page.nextCheckpoint === undefined) {
      return records;
    }
    const key = JSON.stringify(page.nextCheckpoint);
    if (seenCheckpoints.has(key)) {
      throw new Error('Polling Driver repeated its checkpoint');
    }
    seenCheckpoints.add(key);
    checkpoint = page.nextCheckpoint;
  }
}

function normalizedPollingRetry(
  diagnostic: NormalizedPollingDiagnostic,
  attempt: number,
): NormalizedPollingDiagnostic {
  const schedule = calculateRetrySchedule({
    hint: diagnostic,
    attempt,
  });
  return {
    ...diagnostic,
    retryHintMs: schedule.delayMs,
    delaySource: schedule.delaySource,
    nextAttemptAt: schedule.nextAttemptAt,
  };
}
