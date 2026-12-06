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
import { z } from 'zod';

export { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';

export interface SyncBootstrapInspectionOptions {
  bootstrapRunId?: string;
}

export interface SyncBootstrapCommandOptions
  extends SyncBootstrapInspectionOptions {
  expectedRevision?: string;
}

interface SyncBootstrapOperatorCommandBase
  extends SyncBootstrapCommandOptions {
  processName: string;
}

export interface SyncBootstrapStatusCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'STATUS';
}

export interface SyncBootstrapCasesCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'CASES';
}

export interface SyncBootstrapRefreshCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'REFRESH';
  snapshot: 'source' | 'target';
}

export interface SyncBootstrapPairingCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING';
  input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>;
}

export interface SyncBootstrapClassificationCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'CLASSIFY_TARGET_ONLY';
  input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>;
}

export interface SyncBootstrapActivationCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'ACTIVATE';
  input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>;
}

export type SyncBootstrapOperatorCommand =
  | SyncBootstrapStatusCommand
  | SyncBootstrapCasesCommand
  | SyncBootstrapRefreshCommand
  | SyncBootstrapPairingCommand
  | SyncBootstrapClassificationCommand
  | SyncBootstrapActivationCommand;

const nonBlankString = z.string().min(1).refine(
  (value) => value.trim().length > 0,
  'Expected a non-blank string',
);
const commandSelection = {
  processName: nonBlankString,
  bootstrapRunId: nonBlankString.optional(),
  expectedRevision: nonBlankString.optional(),
};
const reviewInput = {
  expectedSourcePollingRunId: nonBlankString,
  expectedTargetPollingRunId: nonBlankString,
  reviewer: nonBlankString,
  reason: nonBlankString,
};
const syncBootstrapOperatorCommandSchema =
  z.discriminatedUnion('kind', [
    z.object({
      ...commandSelection,
      kind: z.literal('STATUS'),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('CASES'),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('REFRESH'),
      snapshot: z.enum(['source', 'target']),
    }),
    z.object({
      ...commandSelection,
      kind: z.enum(['APPROVE_PAIRING', 'REJECT_PAIRING']),
      input: z.object({
        ...reviewInput,
        sourceSystemRecordId: nonBlankString,
        targetSystemRecordId: nonBlankString,
      }),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('CLASSIFY_TARGET_ONLY'),
      input: z.object({
        ...reviewInput,
        targetSystemRecordId: nonBlankString,
        classification: z.literal('UNMANAGED'),
      }),
    }),
    z.object({
      ...commandSelection,
      kind: z.literal('ACTIVATE'),
      input: z.object({
        ...reviewInput,
        maximumSnapshotAgeMs: z.number().int().nonnegative().safe(),
        now: z.date().optional(),
      }),
    }),
  ]) satisfies z.ZodType<SyncBootstrapOperatorCommand>;

export interface SyncBootstrapStatusSuccess {
  ok: true;
  kind: 'STATUS';
  result: SyncBootstrapStatus;
}

export interface SyncBootstrapCasesSuccess {
  ok: true;
  kind: 'CASES';
  result: SyncBootstrapCases;
}

export interface SyncBootstrapRefreshSuccess {
  ok: true;
  kind: 'REFRESH';
  result: SyncBootstrapRefresh;
}

export interface SyncBootstrapPairingResult {
  review: BootstrapMappingDecisionResult;
  status: SyncBootstrapStatus;
  cases: SyncBootstrapCases;
}

export interface SyncBootstrapPairingSuccess {
  ok: true;
  kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING';
  result: SyncBootstrapPairingResult;
}

export interface SyncBootstrapClassificationResult {
  status: SyncBootstrapStatus;
  cases: SyncBootstrapCases;
}

export interface SyncBootstrapClassificationSuccess {
  ok: true;
  kind: 'CLASSIFY_TARGET_ONLY';
  result: SyncBootstrapClassificationResult;
}

export interface SyncBootstrapActivationSuccess {
  ok: true;
  kind: 'ACTIVATE';
  result: SyncBootstrapOperatorActivation;
}

export interface SyncBootstrapCommandFailure {
  ok: false;
  kind:
    | 'MISSING_RUN'
    | 'INVALID_COMMAND'
    | 'STALE_REVISION'
    | 'STALE_EVIDENCE'
    | 'OVER_AGE_EVIDENCE'
    | 'UNRESOLVED_REVIEW'
    | 'INVALID_PHASE'
    | 'UNKNOWN_FAILURE';
  command: SyncBootstrapOperatorCommand['kind'] | 'UNKNOWN';
  message: string;
  error: unknown;
}

export type SyncBootstrapOperatorOutcome =
  | SyncBootstrapStatusSuccess
  | SyncBootstrapCasesSuccess
  | SyncBootstrapRefreshSuccess
  | SyncBootstrapPairingSuccess
  | SyncBootstrapClassificationSuccess
  | SyncBootstrapActivationSuccess
  | SyncBootstrapCommandFailure;

export type SyncBootstrapImmediateOperatorOutcome =
  | Exclude<SyncBootstrapOperatorOutcome, SyncBootstrapRefreshSuccess>;

export function requireSyncBootstrapOperatorResult<T>(
  outcome:
    | { ok: true; result: T }
    | SyncBootstrapCommandFailure,
): T {
  if (outcome.ok) return outcome.result;
  if (outcome.error instanceof Error) throw outcome.error;
  throw new Error(outcome.message);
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

export type SyncBootstrapOperatorPersistence = Pick<
  SyncPersistenceModule,
  | 'inspectBootstrap'
  | 'reviewBootstrapPairing'
  | 'classifyBootstrapTargetOnly'
  | 'activateBootstrap'
  | 'refreshBootstrap'
>;

export class SyncBootstrapOperatorService {
  public constructor(
    private readonly persistence: SyncBootstrapOperatorPersistence,
  ) {}

  public execute(
    command: SyncBootstrapRefreshCommand,
  ): Promise<SyncBootstrapRefreshSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapStatusCommand,
  ): SyncBootstrapStatusSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapCasesCommand,
  ): SyncBootstrapCasesSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapPairingCommand,
  ): SyncBootstrapPairingSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapClassificationCommand,
  ): SyncBootstrapClassificationSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapActivationCommand,
  ): SyncBootstrapActivationSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapOperatorCommand,
  ):
    | SyncBootstrapImmediateOperatorOutcome
    | Promise<SyncBootstrapRefreshSuccess | SyncBootstrapCommandFailure> {
    const rawKindCandidate = typeof command === 'object' &&
        command !== null &&
        'kind' in command &&
        typeof command.kind === 'string'
      ? command.kind
      : 'UNKNOWN';
    const rawKind = rawKindCandidate === 'STATUS' ||
        rawKindCandidate === 'CASES' ||
        rawKindCandidate === 'REFRESH' ||
        rawKindCandidate === 'APPROVE_PAIRING' ||
        rawKindCandidate === 'REJECT_PAIRING' ||
        rawKindCandidate === 'CLASSIFY_TARGET_ONLY' ||
        rawKindCandidate === 'ACTIVATE'
      ? rawKindCandidate
      : 'UNKNOWN';
    const parsed = syncBootstrapOperatorCommandSchema.safeParse(command);
    if (!parsed.success) {
      const failure = this.failure(
        rawKind,
        parsed.error,
        'INVALID_COMMAND',
      );
      return rawKind === 'REFRESH' ? Promise.resolve(failure) : failure;
    }
    const validatedCommand = parsed.data;
    if (validatedCommand.kind === 'REFRESH') {
      return this.executeRefresh(validatedCommand);
    }
    try {
      switch (validatedCommand.kind) {
        case 'STATUS':
          return {
            ok: true,
            kind: 'STATUS',
            result: this.getStatusResult(
              validatedCommand.processName,
              validatedCommand,
            ),
          };
        case 'CASES':
          return {
            ok: true,
            kind: 'CASES',
            result: this.listCasesResult(
              validatedCommand.processName,
              validatedCommand,
            ),
          };
        case 'APPROVE_PAIRING':
        case 'REJECT_PAIRING': {
          const mutation = this.resolvePairing(
            validatedCommand.processName,
            validatedCommand.input,
            validatedCommand.kind,
            validatedCommand,
          );
          return {
            ok: true,
            kind: validatedCommand.kind,
            result: {
              review: mutation.review,
              status: this.toStatus(mutation.after),
              cases: this.toCases(mutation.after),
            },
          };
        }
        case 'CLASSIFY_TARGET_ONLY': {
          const after = this.classifyTargetOnlyResult(
            validatedCommand.processName,
            validatedCommand.input,
            validatedCommand,
          );
          return {
            ok: true,
            kind: 'CLASSIFY_TARGET_ONLY',
            result: {
              status: this.toStatus(after),
              cases: this.toCases(after),
            },
          };
        }
        case 'ACTIVATE':
          return {
            ok: true,
            kind: 'ACTIVATE',
            result: this.activateResult(
              validatedCommand.processName,
              validatedCommand.input,
              validatedCommand,
            ),
          };
      }
    } catch (error) {
      return this.failure(validatedCommand.kind, error);
    }
  }

  public getStatus(
    processName: string,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapStatus {
    const outcome = this.execute({
      kind: 'STATUS',
      processName,
      ...options,
    });
    return requireSyncBootstrapOperatorResult(outcome);
  }

  public listCases(
    processName: string,
    options: SyncBootstrapInspectionOptions = {},
  ): SyncBootstrapCases {
    const outcome = this.execute({
      kind: 'CASES',
      processName,
      ...options,
    });
    return requireSyncBootstrapOperatorResult(outcome);
  }

  public approvePairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): BootstrapMappingDecisionResult {
    const outcome = this.execute({
      kind: 'APPROVE_PAIRING',
      processName,
      input,
      ...options,
    });
    return requireSyncBootstrapOperatorResult(outcome).review;
  }

  public rejectPairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): BootstrapMappingDecisionResult {
    const outcome = this.execute({
      kind: 'REJECT_PAIRING',
      processName,
      input,
      ...options,
    });
    return requireSyncBootstrapOperatorResult(outcome).review;
  }

  public classifyTargetOnly(
    processName: string,
    input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): void {
    const outcome = this.execute({
      kind: 'CLASSIFY_TARGET_ONLY',
      processName,
      input,
      ...options,
    });
    requireSyncBootstrapOperatorResult(outcome);
  }

  public activate(
    processName: string,
    input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions = {},
  ): SyncBootstrapOperatorActivation {
    const outcome = this.execute({
      kind: 'ACTIVATE',
      processName,
      input,
      ...options,
    });
    return requireSyncBootstrapOperatorResult(outcome);
  }

  public async refresh(
    processName: string,
    snapshot: 'source' | 'target',
    options: SyncBootstrapCommandOptions = {},
  ): Promise<SyncBootstrapRefresh> {
    const outcome = await this.execute({
      kind: 'REFRESH',
      processName,
      snapshot,
      ...options,
    });
    return requireSyncBootstrapOperatorResult(outcome);
  }

  private async executeRefresh(
    command: SyncBootstrapRefreshCommand,
  ): Promise<SyncBootstrapRefreshSuccess | SyncBootstrapCommandFailure> {
    try {
      return {
        ok: true,
        kind: 'REFRESH',
        result: await this.refreshResult(
          command.processName,
          command.snapshot,
          command,
        ),
      };
    } catch (error) {
      return this.failure(command.kind, error);
    }
  }

  private getStatusResult(
    processName: string,
    options: SyncBootstrapInspectionOptions,
  ): SyncBootstrapStatus {
    return this.toStatus(this.inspect(processName, options));
  }

  private listCasesResult(
    processName: string,
    options: SyncBootstrapInspectionOptions,
  ): SyncBootstrapCases {
    return this.toCases(this.inspect(processName, options));
  }

  private classifyTargetOnlyResult(
    processName: string,
    input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions,
  ): SyncPersistenceBootstrapInspection {
    const inspection = this.inspect(processName, options);
    return this.executeOperatorCommand(inspection, () =>
      this.persistence.classifyBootstrapTargetOnly({
        processName,
        bootstrapRunId: inspection.bootstrapRunId,
        expectedRevision:
          options.expectedRevision ?? inspection.revision,
        ...input,
      }));
  }

  private activateResult(
    processName: string,
    input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions,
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

  private async refreshResult(
    processName: string,
    snapshot: 'source' | 'target',
    options: SyncBootstrapCommandOptions,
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
      cases: this.toCases(after),
    };
  }

  private resolvePairing(
    processName: string,
    input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
    kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING',
    options: SyncBootstrapCommandOptions,
  ): {
    review: BootstrapMappingDecisionResult;
    after: SyncPersistenceBootstrapInspection;
  } {
    const before = this.inspect(processName, options);
    const persistenceKind = kind === 'APPROVE_PAIRING'
      ? 'APPROVE_BOOTSTRAP_PAIRING'
      : 'REJECT_BOOTSTRAP_PAIRING';
    const after = this.executeOperatorCommand(before, () =>
      this.persistence.reviewBootstrapPairing({
        kind: persistenceKind,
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
      after,
      review: {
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
                  kind !== 'REJECT_PAIRING' ||
                  reviewCase.externalId !== input.sourceSystemRecordId ||
                  targetSystemRecordId !== input.targetSystemRecordId,
              )
              .map((targetSystemRecordId) => ({
                sourceSystemRecordId: reviewCase.externalId,
                targetSystemRecordId,
              })),
          ),
      },
    };
  }

  private inspect(
    processName: string,
    options: SyncBootstrapInspectionOptions,
  ): SyncPersistenceBootstrapInspection {
    try {
      return this.persistence.inspectBootstrap({
        processName,
        ...(options.bootstrapRunId === undefined
          ? {}
          : { bootstrapRunId: options.bootstrapRunId }),
      });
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
        (error.code === 'STALE_EVIDENCE' ||
          error.code === 'OVER_AGE_EVIDENCE')
      ) {
        if (error.code === 'OVER_AGE_EVIDENCE') {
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

  private failure(
    command: SyncBootstrapCommandFailure['command'],
    error: unknown,
    kind = this.failureKind(error),
  ): SyncBootstrapCommandFailure {
    return {
      ok: false,
      kind,
      command,
      message: error instanceof Error ? error.message : String(error),
      error,
    };
  }

  private failureKind(
    error: unknown,
  ): SyncBootstrapCommandFailure['kind'] {
    if (
      error instanceof SyncBootstrapInspectionError &&
      /^No .+ Bootstrap run exists yet/.test(error.message)
    ) {
      return 'MISSING_RUN';
    }
    const cause = error instanceof Error ? error.cause : undefined;
    if (
      error instanceof SyncPersistenceCommandError ||
      cause instanceof SyncPersistenceCommandError
    ) {
      const persistenceError = error instanceof SyncPersistenceCommandError
        ? error
        : cause;
      if (persistenceError.code === 'STALE_REVISION') {
        return 'STALE_REVISION';
      }
      if (persistenceError.code === 'UNRESOLVED_REVIEW') {
        return 'UNRESOLVED_REVIEW';
      }
      if (persistenceError.code === 'INVALID_PHASE') {
        return 'INVALID_PHASE';
      }
      if (persistenceError.code === 'STALE_EVIDENCE') {
        return 'STALE_EVIDENCE';
      }
      if (persistenceError.code === 'OVER_AGE_EVIDENCE') {
        return 'OVER_AGE_EVIDENCE';
      }
    }
    return 'UNKNOWN_FAILURE';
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

  private toCases(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapCases {
    return {
      revision: inspection.revision,
      bootstrapRunId: inspection.bootstrapRunId,
      cases: inspection.cases,
    };
  }
}
