// SPDX-License-Identifier: Apache-2.0
import type {
  SyncBootstrapInspectionPersistence,
  SyncBootstrapInspectionReviewCase,
  SyncBootstrapInspectionRun,
} from '../contracts/sync-persistence.js';
import {
  SyncBootstrapInspectionError,
} from '../contracts/sync-persistence.js';

export { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';

export interface SyncBootstrapInspectionOptions {
  bootstrapRunId?: string;
}

export interface SyncBootstrapStatus {
  bootstrapRunId: string;
  processName: string;
  phase: SyncBootstrapInspectionRun['status'];
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  reviewCounts: {
    current: number;
    open: number;
    resolved: number;
  };
  schedule: {
    registered: boolean;
    enabled: boolean | undefined;
    nextDueAt: string | undefined;
    wasEnabledBeforeBootstrap: boolean | undefined;
  };
}

export interface SyncBootstrapCases {
  bootstrapRunId: string;
  cases: SyncBootstrapInspectionReviewCase[];
}

export class SyncBootstrapOperatorService {
  public constructor(
    private readonly persistence: SyncBootstrapInspectionPersistence,
  ) {}

  public getStatus(
    processName: string,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapStatus {
    const run = this.resolveRun(processName, options.bootstrapRunId);
    const reviewCounts = this.persistence.getBootstrapReviewCounts(run.id);
    const schedule = this.persistence.getSyncSchedule(run.processName);

    return {
      bootstrapRunId: run.id,
      processName: run.processName,
      phase: run.status,
      syncRunId: run.syncRunId,
      startedAt: run.startedAt,
      completedAt: run.completedAt,
      errorMessage: run.errorMessage,
      sourceSystemId: run.sourceSystemId,
      targetSystemId: run.targetSystemId,
      sourceSnapshotId: run.sourceSnapshotId,
      targetSnapshotId: run.targetSnapshotId,
      reviewCounts,
      schedule: {
        registered: schedule !== undefined,
        enabled: schedule?.enabled,
        nextDueAt: schedule?.nextDueAt,
        wasEnabledBeforeBootstrap: run.scheduleWasEnabled,
      },
    };
  }

  public listCases(
    processName: string,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapCases {
    const run = this.resolveRun(processName, options.bootstrapRunId);
    return {
      bootstrapRunId: run.id,
      cases: this.persistence.listCurrentBootstrapReviewCases(run.id),
    };
  }

  private resolveRun(
    processName: string,
    bootstrapRunId: string | undefined,
  ): SyncBootstrapInspectionRun {
    const run = bootstrapRunId === undefined
      ? this.persistence.getLatestBootstrapRun(processName)
      : this.persistence.getBootstrapRun(bootstrapRunId);
    if (run !== undefined) {
      if (run.processName !== processName) {
        throw new SyncBootstrapInspectionError(
          `Bootstrap run ${run.id} belongs to ${run.processName}, ` +
            `not ${processName}`,
        );
      }
      return run;
    }
    if (bootstrapRunId !== undefined) {
      throw new SyncBootstrapInspectionError(
        `Bootstrap run ${bootstrapRunId} was not found; ` +
          'run "bootstrap status" without --bootstrap-run-id to inspect ' +
          'the latest run',
      );
    }
    throw new SyncBootstrapInspectionError(
      `No ${processName} Bootstrap run exists yet; ` +
        'start the engine so the Sync Bootstrap can record one',
    );
  }
}
