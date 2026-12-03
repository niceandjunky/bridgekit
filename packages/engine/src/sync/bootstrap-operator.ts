// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateBootstrapReviewInput,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncBootstrapActivationProcess,
  SyncBootstrapActivationResult,
  SyncBootstrapInspectionPersistence,
  SyncBootstrapInspectionReviewCase,
  SyncBootstrapInspectionRun,
  SyncBootstrapPersistence,
  SyncBootstrapRefreshProcess,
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
  deliveryStatus?: SyncBootstrapActivationResult['deliveryStatus'];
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

export interface SyncBootstrapRefresh {
  bootstrapRunId: string;
  snapshot: 'source' | 'target';
  before: Pick<
    SyncBootstrapStatus,
    'phase' | 'sourceSnapshotId' | 'targetSnapshotId'
  >;
  after: SyncBootstrapStatus;
  outcomes: {
    total: number;
    autoMatches: number;
    plannedCreates: number;
    unmanaged: number;
    pendingManualReview: number;
  };
  cases: SyncBootstrapCases;
}

export interface SyncBootstrapOperatorActivation
  extends SyncBootstrapActivationResult {
  schedule: SyncBootstrapStatus['schedule'];
}

export class SyncBootstrapOperatorService {
  public constructor(
    private readonly persistence: SyncBootstrapInspectionPersistence,
    private readonly refreshProcess?: SyncBootstrapRefreshProcess,
    private readonly reviewPersistence?: Pick<
      SyncBootstrapPersistence,
      | 'resolveSyncBootstrapPairing'
      | 'classifySyncBootstrapTargetOnly'
    >,
    private readonly activationProcess?: SyncBootstrapActivationProcess,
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
      ...(run.deliveryStatus === undefined
        ? {}
        : { deliveryStatus: run.deliveryStatus }),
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

  public approvePairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    options: SyncBootstrapInspectionOptions = {},
  ): BootstrapMappingDecisionResult {
    return this.resolvePairing(processName, input, 'APPROVE_MAPPING', options);
  }

  public rejectPairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    options: SyncBootstrapInspectionOptions = {},
  ): BootstrapMappingDecisionResult {
    return this.resolvePairing(processName, input, 'REJECT_PAIRING', options);
  }

  public classifyTargetOnly(
    processName: string,
    input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>,
    options: SyncBootstrapInspectionOptions = {},
  ): void {
    const reviewPersistence = this.requireReviewPersistence(processName);
    const run = this.resolveRun(processName, options.bootstrapRunId);
    reviewPersistence.classifySyncBootstrapTargetOnly({
      ...input,
      bootstrapRunId: run.id,
    });
  }

  public activate(
    processName: string,
    input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapOperatorActivation {
    if (this.activationProcess === undefined) {
      throw new SyncBootstrapInspectionError(
        `No activation process is configured for ${processName}`,
      );
    }
    if (this.activationProcess.processName !== processName) {
      throw new SyncBootstrapInspectionError(
        `Configured activation process ${this.activationProcess.processName} ` +
          `does not own ${processName}`,
      );
    }
    const run = this.resolveRun(processName, options.bootstrapRunId);
    if (
      run.status !== 'AWAITING_REVIEW' &&
      run.status !== 'AWAITING_ACTIVATION'
    ) {
      throw new SyncBootstrapInspectionError(
        `Bootstrap run ${run.id} has phase ${run.status} and cannot be activated`,
      );
    }
    if (
      run.sourceSnapshotId !== input.expectedSourcePollingRunId ||
      run.targetSnapshotId !== input.expectedTargetPollingRunId
    ) {
      throw new SyncBootstrapInspectionError(
        `Bootstrap activation snapshot versions do not match run ${run.id}`,
      );
    }

    const result = this.activationProcess.activate({
      ...input,
      bootstrapRunId: run.id,
    });
    if (
      result.bootstrapRunId !== run.id ||
      result.status !== 'SUCCESS' ||
      result.sourcePollingRunId !== input.expectedSourcePollingRunId ||
      result.targetPollingRunId !== input.expectedTargetPollingRunId
    ) {
      throw new SyncBootstrapInspectionError(
        `Activation process returned an unexpected result for Bootstrap run ${run.id}`,
      );
    }
    const status = this.getStatus(processName, { bootstrapRunId: run.id });
    if (status.phase !== 'SUCCESS') {
      throw new SyncBootstrapInspectionError(
        `Bootstrap run ${run.id} did not reach SUCCESS after activation`,
      );
    }
    return {
      ...result,
      deliveryStatus: status.deliveryStatus ?? result.deliveryStatus,
      schedule: status.schedule,
    };
  }

  public async refresh(
    processName: string,
    snapshot: 'source' | 'target',
    options: SyncBootstrapInspectionOptions = {},
  ): Promise<SyncBootstrapRefresh> {
    const run = this.resolveRun(processName, options.bootstrapRunId);
    const latest = this.persistence.getLatestBootstrapRun(processName);
    if (latest?.id !== run.id) {
      throw new SyncBootstrapInspectionError(
        `Bootstrap run ${run.id} is not the latest ` +
          `${processName} Bootstrap run and cannot be refreshed`,
      );
    }
    if (run.status !== 'AWAITING_REVIEW' &&
        run.status !== 'AWAITING_ACTIVATION') {
      throw new SyncBootstrapInspectionError(
        `Bootstrap run ${run.id} has phase ${run.status} and cannot be refreshed; ` +
          'only the latest review or activation run can be refreshed',
      );
    }
    if (this.refreshProcess === undefined) {
      throw new SyncBootstrapInspectionError(
        `No refresh process is configured for ${processName}`,
      );
    }
    if (this.refreshProcess.processName !== processName) {
      throw new SyncBootstrapInspectionError(
        `Configured refresh process ${this.refreshProcess.processName} ` +
          `does not own ${processName}`,
      );
    }

    const report = await this.refreshProcess.refresh({
      bootstrapRunId: run.id,
      snapshot,
    });
    if (report.bootstrapRunId !== run.id ||
        report.processName !== processName) {
      throw new SyncBootstrapInspectionError(
        `Refresh process returned a report for Bootstrap run/process ` +
          `${report.bootstrapRunId}/${report.processName} instead of ` +
          `${run.id}/${processName}`,
      );
    }
    const retainedSnapshot = snapshot === 'source'
      ? {
          field: 'target',
          before: run.targetSnapshotId,
          after: report.targetPollingRunId,
        }
      : {
          field: 'source',
          before: run.sourceSnapshotId,
          after: report.sourcePollingRunId,
        };
    if (retainedSnapshot.before !== retainedSnapshot.after) {
      throw new SyncBootstrapInspectionError(
        `Refresh process changed the retained ${retainedSnapshot.field} ` +
          `snapshot for Bootstrap run ${run.id}`,
      );
    }

    return {
      bootstrapRunId: run.id,
      snapshot,
      before: {
        phase: run.status,
        sourceSnapshotId: run.sourceSnapshotId,
        targetSnapshotId: run.targetSnapshotId,
      },
      after: this.getStatus(processName, { bootstrapRunId: run.id }),
      outcomes: report.counts,
      cases: this.listCases(processName, { bootstrapRunId: run.id }),
    };
  }

  private resolvePairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    decision: 'APPROVE_MAPPING' | 'REJECT_PAIRING',
    options: SyncBootstrapInspectionOptions,
  ): BootstrapMappingDecisionResult {
    const reviewPersistence = this.requireReviewPersistence(processName);
    const run = this.resolveRun(processName, options.bootstrapRunId);
    return reviewPersistence.resolveSyncBootstrapPairing({
      ...input,
      bootstrapRunId: run.id,
    }, decision);
  }

  private requireReviewPersistence(processName: string): Pick<
    SyncBootstrapPersistence,
    | 'resolveSyncBootstrapPairing'
    | 'classifySyncBootstrapTargetOnly'
  > {
    if (this.reviewPersistence === undefined) {
      throw new SyncBootstrapInspectionError(
        `No review persistence is configured for ${processName}`,
      );
    }
    return this.reviewPersistence;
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
