// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateBootstrapReviewInput,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncBootstrapActivationResult,
  SyncBootstrapInspectionReviewCase,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceModule,
} from '../contracts/sync-persistence.js';
import {
  SyncBootstrapInspectionError,
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';

export { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';

export interface SyncBootstrapInspectionOptions {
  bootstrapRunId?: string;
}

export interface SyncBootstrapCommandOptions
  extends SyncBootstrapInspectionOptions {
  expectedRevision?: string;
}

export interface SyncBootstrapStatus {
  revision: string;
  bootstrapRunId: string;
  processName: string;
  phase: SyncPersistenceBootstrapInspection['phase'];
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  deliveryStatus?: SyncBootstrapActivationResult['deliveryStatus'];
  reviewCounts: SyncPersistenceBootstrapInspection['reviewCounts'];
  schedule: SyncPersistenceBootstrapInspection['schedule'];
}

export interface SyncBootstrapCases {
  revision: string;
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
  public constructor(private readonly persistence: SyncPersistenceModule) {}

  public getStatus(
    processName: string,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapStatus {
    return this.toStatus(this.inspect(processName, options));
  }

  public listCases(
    processName: string,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapCases {
    const inspection = this.inspect(processName, options);
    return {
      revision: inspection.revision,
      bootstrapRunId: inspection.bootstrapRunId,
      cases: inspection.cases,
    };
  }

  public approvePairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): BootstrapMappingDecisionResult {
    return this.resolvePairing(
      processName,
      input,
      'APPROVE_BOOTSTRAP_PAIRING',
      options,
    );
  }

  public rejectPairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): BootstrapMappingDecisionResult {
    return this.resolvePairing(
      processName,
      input,
      'REJECT_BOOTSTRAP_PAIRING',
      options,
    );
  }

  public classifyTargetOnly(
    processName: string,
    input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): void {
    const inspection = this.inspect(processName, options);
    this.executeOperatorCommand(inspection, () =>
      this.persistence.classifyBootstrapTargetOnly({
            processName,
        bootstrapRunId: inspection.bootstrapRunId,
        expectedRevision:
          options.expectedRevision ?? inspection.revision,
        ...input,
      }));
  }

  public activate(
    processName: string,
    input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): SyncBootstrapOperatorActivation {
    const inspection = this.inspect(processName, options);
    const result = this.executeOperatorCommand(inspection, () =>
      this.persistence.activateBootstrap({
            processName,
        bootstrapRunId: inspection.bootstrapRunId,
        expectedRevision:
          options.expectedRevision ?? inspection.revision,
        ...input,
      }));
    if (
      result.phase !== 'SUCCESS' ||
      result.triggerId === undefined ||
      result.actionCount === undefined ||
      result.deliveryStatus === undefined ||
      result.sourceSnapshotId === undefined ||
      result.targetSnapshotId === undefined
    ) {
      throw new Error(
        `Bootstrap activation returned incomplete state for ` +
          inspection.bootstrapRunId,
      );
    }
    return {
      bootstrapRunId: result.bootstrapRunId,
      status: 'SUCCESS',
      sourcePollingRunId: result.sourceSnapshotId,
      targetPollingRunId: result.targetSnapshotId,
      triggerId: result.triggerId,
      actionCount: result.actionCount,
      deliveryStatus: result.deliveryStatus,
      schedule: result.schedule,
    };
  }

  public async refresh(
    processName: string,
    snapshot: 'source' | 'target',
    options: SyncBootstrapCommandOptions = {},
  ): Promise<SyncBootstrapRefresh> {
    const before = this.inspect(processName, options);
    const after = await this.persistence.refreshBootstrap({
        processName,
      bootstrapRunId: before.bootstrapRunId,
      expectedRevision: options.expectedRevision ?? before.revision,
      snapshot,
    });
    return {
      bootstrapRunId: after.bootstrapRunId,
      snapshot,
      before: {
        phase: before.phase,
        sourceSnapshotId: before.sourceSnapshotId,
        targetSnapshotId: before.targetSnapshotId,
      },
      after: this.toStatus(after),
      outcomes: after.refresh.counts,
      cases: {
        revision: after.revision,
        bootstrapRunId: after.bootstrapRunId,
        cases: after.cases,
      },
    };
  }

  private resolvePairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    kind: 'APPROVE_BOOTSTRAP_PAIRING' | 'REJECT_BOOTSTRAP_PAIRING',
    options: SyncBootstrapCommandOptions,
  ): BootstrapMappingDecisionResult {
    const before = this.inspect(processName, options);
    const after = this.executeOperatorCommand(before, () =>
      this.persistence.reviewBootstrapPairing({
      kind,
      processName,
      bootstrapRunId: before.bootstrapRunId,
      expectedRevision:
        options.expectedRevision ?? before.revision,
      ...input,
      }));
    const casesById = new Map(after.cases.map((reviewCase) => [
      reviewCase.caseId,
      reviewCase,
    ]));
    const resolvedCaseCount = before.cases.filter(
      (reviewCase) =>
        reviewCase.state === 'OPEN' &&
        casesById.get(reviewCase.caseId)?.state === 'RESOLVED',
    ).length;
    return {
      sourceSystemRecordId: input.sourceSystemRecordId,
      targetSystemRecordId: input.targetSystemRecordId,
      resolvedCaseCount,
      remainingPairings: after.cases
        .filter(
          (reviewCase) =>
            reviewCase.state === 'OPEN' &&
            reviewCase.systemId === after.sourceSystemId,
        )
        .flatMap((reviewCase) =>
          reviewCase.candidateRecordIds
            .filter(
              (targetSystemRecordId) =>
                kind !== 'REJECT_BOOTSTRAP_PAIRING' ||
                reviewCase.externalId !== input.sourceSystemRecordId ||
                targetSystemRecordId !== input.targetSystemRecordId,
            )
            .map((targetSystemRecordId) => ({
              sourceSystemRecordId: reviewCase.externalId,
              targetSystemRecordId,
            })),
        ),
    };
  }

  private inspect(
    processName: string,
    options: SyncBootstrapInspectionOptions,
  ): SyncPersistenceBootstrapInspection {
    try {
      const inspection = this.persistence.inspectBootstrap({
        processName,
        ...(options.bootstrapRunId === undefined
          ? {}
          : { bootstrapRunId: options.bootstrapRunId }),
      });
      if (!inspection.schedule.registered) {
        throw new SyncBootstrapInspectionError(
          `Sync process ${processName} is not registered`,
        );
      }
      return inspection;
    } catch (error) {
      if (error instanceof Error) {
        if (
          error.message ===
            `No ${processName} Sync Bootstrap run exists`
        ) {
          throw new SyncBootstrapInspectionError(
            `No ${processName} Bootstrap run exists yet; ` +
              'start the engine so the Sync Bootstrap can record one',
          );
        }
        throw new SyncBootstrapInspectionError(
          error.message
            .replace('Sync Bootstrap review case', 'Review case')
            .replace('Sync Bootstrap run', 'Bootstrap run'),
          { cause: error },
        );
      }
      throw error;
    }
  }

  private executeOperatorCommand(
    inspection: SyncPersistenceBootstrapInspection,
    operation: () => SyncPersistenceBootstrapInspection,
  ): SyncPersistenceBootstrapInspection {
    try {
      return operation();
    } catch (error) {
      if (
        error instanceof SyncPersistenceCommandError &&
        error.code === 'UNRESOLVED_REVIEW'
      ) {
        throw new SyncBootstrapInspectionError(
          `Bootstrap run ${inspection.bootstrapRunId} has unresolved ` +
            'bootstrap review cases',
          { cause: error },
        );
      }
      if (
        error instanceof SyncPersistenceCommandError &&
        error.code === 'STALE_EVIDENCE'
      ) {
        if (error.message.includes('snapshot maximum age')) {
          throw new SyncBootstrapInspectionError(error.message, {
            cause: error,
          });
        }
        throw new SyncBootstrapInspectionError(
          `Bootstrap run ${inspection.bootstrapRunId} snapshot versions ` +
            'do not match current evidence',
          { cause: error },
        );
      }
      throw error;
    }
  }

  private toStatus(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapStatus {
    return {
      revision: inspection.revision,
      bootstrapRunId: inspection.bootstrapRunId,
      processName: inspection.processName,
      phase: inspection.phase,
      syncRunId: inspection.syncRunId,
      startedAt: inspection.startedAt,
      completedAt: inspection.completedAt,
      errorMessage: inspection.errorMessage,
      sourceSystemId: inspection.sourceSystemId,
      targetSystemId: inspection.targetSystemId,
      sourceSnapshotId: inspection.sourceSnapshotId,
      targetSnapshotId: inspection.targetSnapshotId,
      ...(inspection.deliveryStatus === undefined
        ? {}
        : { deliveryStatus: inspection.deliveryStatus }),
      reviewCounts: inspection.reviewCounts,
      schedule: inspection.schedule,
    };
  }
}
