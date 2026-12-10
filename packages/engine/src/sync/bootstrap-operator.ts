// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import type {
  AcceptSyncBootstrapProposalsInput,
  ActivateBootstrapReviewInput,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncBootstrapActivationResult,
  SyncBootstrapInspectionReviewCase,
  SyncBootstrapPairing,
  SyncBootstrapProposalAcceptanceCounts,
  SyncBootstrapProposalAcceptanceResult,
  SyncPersistenceBootstrapInspection,
  SyncPersistenceModule,
} from '../contracts/sync-persistence.js';
import {
  SyncBootstrapInspectionError,
  SyncPersistenceCommandError,
} from '../contracts/sync-persistence.js';
import { z } from 'zod';
import { resolveBootstrapPairing } from './bootstrap-pairing.js';

export { SyncBootstrapInspectionError } from '../contracts/sync-persistence.js';

interface SyncBootstrapInspectionOptions {
  bootstrapRunId?: string;
}

interface SyncBootstrapCommandOptions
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

export interface SyncBootstrapStartCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'START';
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

export interface SyncBootstrapApproveAllCommand
  extends SyncBootstrapOperatorCommandBase {
  kind: 'APPROVE_ALL';
  input: Omit<
    AcceptSyncBootstrapProposalsInput,
    'bootstrapRunId' | 'processName' | 'expectedRevision'
  >;
}

export type SyncBootstrapOperatorCommand =
  | SyncBootstrapStatusCommand
  | SyncBootstrapCasesCommand
  | SyncBootstrapStartCommand
  | SyncBootstrapRefreshCommand
  | SyncBootstrapPairingCommand
  | SyncBootstrapClassificationCommand
  | SyncBootstrapActivationCommand
  | SyncBootstrapApproveAllCommand;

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
      kind: z.literal('START'),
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
    z.object({
      ...commandSelection,
      kind: z.literal('APPROVE_ALL'),
      input: z.object({
        ...reviewInput,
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

export interface SyncBootstrapStartSuccess {
  ok: true;
  kind: 'START';
  result: SyncBootstrapStatus;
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

export interface SyncBootstrapProposalAcceptance {
  reviewer: string;
  reason: string;
  acceptedAt: string;
  acceptedProposalGroupCount: number;
  acceptedCounts: SyncBootstrapProposalAcceptanceCounts;
  userDecidedSkipCount: number;
  ambiguousSkipCount: number;
  status: SyncBootstrapStatus;
  cases: SyncBootstrapCases;
}

export interface SyncBootstrapProposalAcceptanceSuccess {
  ok: true;
  kind: 'APPROVE_ALL';
  result: SyncBootstrapProposalAcceptance;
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
  | SyncBootstrapStartSuccess
  | SyncBootstrapRefreshSuccess
  | SyncBootstrapPairingSuccess
  | SyncBootstrapClassificationSuccess
  | SyncBootstrapActivationSuccess
  | SyncBootstrapProposalAcceptanceSuccess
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
  targetSystemId: string | undefined;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  deliveryStatus?: SyncBootstrapActivationResult['deliveryStatus'];
  triggerId?: string;
  actionCount?: number;
  actionCounts?: SyncPersistenceBootstrapInspection['actionCounts'];
  reviewCounts: SyncPersistenceBootstrapInspection['reviewCounts'];
  schedule: SyncPersistenceBootstrapInspection['schedule'];
}

export interface SyncBootstrapCases {
  revision: string;
  bootstrapRunId: string;
  cases: SyncBootstrapOperatorReviewCase[];
}

export interface SyncBootstrapOperatorReviewCase
  extends SyncBootstrapInspectionReviewCase {
  caseGroupId: string;
  pairings: SyncBootstrapPairing[];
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

type SyncBootstrapOperatorMethods =
  | 'inspectBootstrap'
  | 'startBootstrap'
  | 'reviewBootstrapPairing'
  | 'classifyBootstrapTargetOnly'
  | 'acceptBootstrapProposals'
  | 'activateBootstrap'
  | 'refreshBootstrap';

export type SyncBootstrapOperatorPersistence =
  | Pick<SyncPersistenceModule, SyncBootstrapOperatorMethods>
  | ({
      readonly asynchronous: true;
    } & {
      [Method in SyncBootstrapOperatorMethods]:
        (...parameters: Parameters<SyncPersistenceModule[Method]>) =>
          Promise<Awaited<ReturnType<SyncPersistenceModule[Method]>>>;
    });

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
    command: SyncBootstrapStartCommand,
  ): SyncBootstrapStartSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapPairingCommand,
  ): SyncBootstrapPairingSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapClassificationCommand,
  ): SyncBootstrapClassificationSuccess | SyncBootstrapCommandFailure;
  public execute(
    command: SyncBootstrapActivationCommand,
  ): Promise<SyncBootstrapActivationSuccess | SyncBootstrapCommandFailure>;
  public execute(
    command: SyncBootstrapApproveAllCommand,
  ):
    | SyncBootstrapProposalAcceptanceSuccess
    | SyncBootstrapCommandFailure
    | Promise<
        SyncBootstrapProposalAcceptanceSuccess | SyncBootstrapCommandFailure
      >;
  public execute(
    command: SyncBootstrapOperatorCommand,
  ): SyncBootstrapOperatorOutcome | Promise<SyncBootstrapOperatorOutcome> {
    const rawKindCandidate = typeof command === 'object' &&
        command !== null &&
        'kind' in command &&
        typeof command.kind === 'string'
      ? command.kind
      : 'UNKNOWN';
    const rawKind = rawKindCandidate === 'STATUS' ||
        rawKindCandidate === 'CASES' ||
        rawKindCandidate === 'START' ||
        rawKindCandidate === 'REFRESH' ||
        rawKindCandidate === 'APPROVE_PAIRING' ||
        rawKindCandidate === 'REJECT_PAIRING' ||
        rawKindCandidate === 'CLASSIFY_TARGET_ONLY' ||
        rawKindCandidate === 'ACTIVATE' ||
        rawKindCandidate === 'APPROVE_ALL'
      ? rawKindCandidate
      : 'UNKNOWN';
    const parsed = syncBootstrapOperatorCommandSchema.safeParse(command);
    if (!parsed.success) {
      const failure = this.failure(
        rawKind,
        parsed.error,
        'INVALID_COMMAND',
      );
      return rawKind === 'REFRESH' || rawKind === 'ACTIVATE'
        ? Promise.resolve(failure)
        : failure;
    }
    const validatedCommand = parsed.data;
    if (isAsyncBootstrapPersistence(this.persistence)) {
      return this.executeAsync(validatedCommand);
    }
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
        case 'START':
          return {
            ok: true,
            kind: 'START',
            result: this.startResult(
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
          return this.executeActivation(validatedCommand);
        case 'APPROVE_ALL': {
          const result = this.approveAllResult(
            validatedCommand.processName,
            validatedCommand.input,
            validatedCommand,
          );
          return {
            ok: true,
            kind: 'APPROVE_ALL',
            result,
          };
        }
      }
    } catch (error) {
      return this.failure(validatedCommand.kind, error);
    }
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

  private async executeAsync(
    command: SyncBootstrapOperatorCommand,
  ): Promise<SyncBootstrapOperatorOutcome> {
      try {
        const before = await this.inspectAsync(
          command.processName,
          command,
        );
        switch (command.kind) {
          case 'STATUS':
            return {
              ok: true,
              kind: 'STATUS',
              result: this.toStatus(before),
            };
          case 'CASES':
            return {
              ok: true,
              kind: 'CASES',
              result: this.toCases(before),
            };
          case 'START': {
            const after = await this.executeAsyncOperatorCommand(before, () =>
              asAsyncBootstrapPersistence(this.persistence).startBootstrap({
                processName: command.processName,
                bootstrapRunId: before.bootstrapRunId,
                expectedRevision:
                  command.expectedRevision ?? before.revision,
              }));
            return {
              ok: true,
              kind: 'START',
              result: this.toStatus(after),
            };
          }
          case 'APPROVE_PAIRING':
          case 'REJECT_PAIRING': {
            const after = await this.executeAsyncOperatorCommand(before, () =>
              asAsyncBootstrapPersistence(this.persistence)
                .reviewBootstrapPairing({
                  kind: command.kind === 'APPROVE_PAIRING'
                    ? 'APPROVE_BOOTSTRAP_PAIRING'
                    : 'REJECT_BOOTSTRAP_PAIRING',
                  processName: command.processName,
                  bootstrapRunId: before.bootstrapRunId,
                  expectedRevision:
                    command.expectedRevision ?? before.revision,
                  ...command.input,
                }));
            return {
              ok: true,
              kind: command.kind,
              result: {
                review: pairingDecision(
                  command.kind,
                  command.input,
                  before,
                  after,
                ),
                status: this.toStatus(after),
                cases: this.toCases(after),
              },
            };
          }
          case 'CLASSIFY_TARGET_ONLY': {
            const after = await this.executeAsyncOperatorCommand(before, () =>
              asAsyncBootstrapPersistence(this.persistence)
                .classifyBootstrapTargetOnly({
                  processName: command.processName,
                  bootstrapRunId: before.bootstrapRunId,
                  expectedRevision:
                    command.expectedRevision ?? before.revision,
                  ...command.input,
                }));
            return {
              ok: true,
              kind: 'CLASSIFY_TARGET_ONLY',
              result: {
                status: this.toStatus(after),
                cases: this.toCases(after),
              },
            };
          }
          case 'ACTIVATE': {
            const after = await this.executeAsyncOperatorCommand(before, () =>
              asAsyncBootstrapPersistence(this.persistence).activateBootstrap({
                processName: command.processName,
                bootstrapRunId: before.bootstrapRunId,
                expectedRevision:
                  command.expectedRevision ?? before.revision,
                ...command.input,
              }));
            if (
              after.phase !== 'SUCCESS' ||
              after.triggerId === undefined ||
              after.actionCount === undefined ||
              after.deliveryStatus === undefined ||
              after.sourceSnapshotId === undefined ||
              after.targetSnapshotId === undefined
            ) {
              throw new Error(
                `Bootstrap activation returned incomplete state for ` +
                  before.bootstrapRunId,
              );
            }
            return {
              ok: true,
              kind: 'ACTIVATE',
              result: {
                bootstrapRunId: after.bootstrapRunId,
                status: 'SUCCESS',
                sourcePollingRunId: after.sourceSnapshotId,
                targetPollingRunId: after.targetSnapshotId,
                triggerId: after.triggerId,
                actionCount: after.actionCount,
                deliveryStatus: after.deliveryStatus,
                schedule: after.schedule,
              },
            };
          }
          case 'APPROVE_ALL': {
            const after = await this.executeAsyncOperatorCommand(before, () =>
              asAsyncBootstrapPersistence(this.persistence)
                .acceptBootstrapProposals(this.proposalAcceptanceInput(
                  command.processName,
                  before,
                  command.input,
                  command,
                )));
            return {
              ok: true,
              kind: 'APPROVE_ALL',
              result: this.toProposalAcceptance(after),
            };
          }
          case 'REFRESH': {
            const after = await asAsyncBootstrapPersistence(this.persistence)
              .refreshBootstrap({
                processName: command.processName,
                bootstrapRunId: before.bootstrapRunId,
                expectedRevision:
                  command.expectedRevision ?? before.revision,
                snapshot: command.snapshot,
              });
            return {
              ok: true,
              kind: 'REFRESH',
              result: {
                bootstrapRunId: after.bootstrapRunId,
                snapshot: command.snapshot,
                before: {
                  phase: before.phase,
                  sourceSnapshotId: before.sourceSnapshotId,
                  targetSnapshotId: before.targetSnapshotId,
                },
                after: this.toStatus(after),
                outcomes: after.refresh.counts,
                cases: this.toCases(after),
              },
            };
          }
        }
      } catch (error) {
        return this.failure(command.kind, error);
      }
    }

    private async inspectAsync(
      processName: string,
      options: SyncBootstrapInspectionOptions,
    ): Promise<SyncPersistenceBootstrapInspection> {
      try {
        return await asAsyncBootstrapPersistence(this.persistence)
          .inspectBootstrap({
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

  private startResult(
    processName: string,
    options: SyncBootstrapCommandOptions,
  ): SyncBootstrapStatus {
    const inspection = this.inspect(processName, options);
    return this.toStatus(this.executeOperatorCommand(inspection, () =>
      asSyncBootstrapPersistence(this.persistence).startBootstrap({
        processName,
        bootstrapRunId: inspection.bootstrapRunId,
        expectedRevision:
          options.expectedRevision ?? inspection.revision,
      })));
  }

  private classifyTargetOnlyResult(
    processName: string,
    input: Omit<ClassifyBootstrapTargetOnlyInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions,
  ): SyncPersistenceBootstrapInspection {
    const inspection = this.inspect(processName, options);
    return this.executeOperatorCommand(inspection, () =>
      asSyncBootstrapPersistence(this.persistence).classifyBootstrapTargetOnly({
        processName,
        bootstrapRunId: inspection.bootstrapRunId,
        expectedRevision:
          options.expectedRevision ?? inspection.revision,
        ...input,
      }));
  }

  private approveAllResult(
    processName: string,
    input: Omit<
      AcceptSyncBootstrapProposalsInput,
      'bootstrapRunId' | 'processName' | 'expectedRevision'
    >,
    options: SyncBootstrapCommandOptions,
  ): SyncBootstrapProposalAcceptance {
    const inspection = this.inspect(processName, options);
    return this.toProposalAcceptance(
      this.executeOperatorCommand(inspection, () =>
        asSyncBootstrapPersistence(this.persistence).acceptBootstrapProposals(
          this.proposalAcceptanceInput(
            processName,
            inspection,
            input,
            options,
          ),
        )),
    );
  }

  private proposalAcceptanceInput(
    processName: string,
    inspection: SyncPersistenceBootstrapInspection,
    input: Omit<
      AcceptSyncBootstrapProposalsInput,
      'bootstrapRunId' | 'processName' | 'expectedRevision'
    >,
    options: SyncBootstrapCommandOptions,
  ): AcceptSyncBootstrapProposalsInput {
    return {
      processName,
      bootstrapRunId: inspection.bootstrapRunId,
      expectedRevision: options.expectedRevision ?? inspection.revision,
      ...input,
    };
  }

  private async activateResult(
    processName: string,
    input: Omit<ActivateBootstrapReviewInput, 'bootstrapRunId'>,
    options: SyncBootstrapCommandOptions,
  ): Promise<SyncBootstrapOperatorActivation> {
    const inspection = this.inspect(processName, options);
    const result = await this.executeAsyncOperatorCommand(inspection, () =>
      asSyncBootstrapPersistence(this.persistence).activateBootstrap({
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

  private async executeActivation(
    command: SyncBootstrapActivationCommand,
  ): Promise<SyncBootstrapActivationSuccess | SyncBootstrapCommandFailure> {
    try {
      return {
        ok: true,
        kind: 'ACTIVATE',
        result: await this.activateResult(
          command.processName,
          command.input,
          command,
        ),
      };
    } catch (error) {
      return this.failure(command.kind, error);
    }
  }

  private async refreshResult(
    processName: string,
    snapshot: 'source' | 'target',
    options: SyncBootstrapCommandOptions,
  ): Promise<SyncBootstrapRefresh> {
    const before = this.inspect(processName, options);
    const after = await asSyncBootstrapPersistence(this.persistence)
      .refreshBootstrap({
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
      asSyncBootstrapPersistence(this.persistence).reviewBootstrapPairing({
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
      return asSyncBootstrapPersistence(this.persistence).inspectBootstrap({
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

  private executeOperatorCommand<
    Result extends SyncPersistenceBootstrapInspection,
  >(
    inspection: SyncPersistenceBootstrapInspection,
    operation: () => Result,
  ): Result {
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

  private async executeAsyncOperatorCommand<
    Result extends SyncPersistenceBootstrapInspection,
  >(
    inspection: SyncPersistenceBootstrapInspection,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    try {
      return await operation();
    } catch (error) {
      return this.executeOperatorCommand(
        inspection,
        () => {
          throw error;
        },
      );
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
      const persistenceError: SyncPersistenceCommandError =
        error instanceof SyncPersistenceCommandError
          ? error
          : cause as SyncPersistenceCommandError;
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
      ...(inspection.triggerId === undefined
        ? {}
        : { triggerId: inspection.triggerId }),
      ...(inspection.actionCount === undefined
        ? {}
        : { actionCount: inspection.actionCount }),
      ...(inspection.actionCounts === undefined
        ? {}
        : { actionCounts: inspection.actionCounts }),
      reviewCounts: inspection.reviewCounts,
      schedule: inspection.schedule,
    };
  }

  private toProposalAcceptance(
    result: SyncBootstrapProposalAcceptanceResult,
  ): SyncBootstrapProposalAcceptance {
    return {
      reviewer: result.reviewer,
      reason: result.reason,
      acceptedAt: result.acceptedAt,
      acceptedProposalGroupCount: result.acceptedProposalGroupCount,
      acceptedCounts: result.acceptedCounts,
      userDecidedSkipCount: result.userDecidedSkipCount,
      ambiguousSkipCount: result.ambiguousSkipCount,
      status: this.toStatus(result),
      cases: this.toCases(result),
    };
  }

  private toCases(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapCases {
    const cases = this.groupCases(inspection);
    return {
      revision: inspection.revision,
      bootstrapRunId: inspection.bootstrapRunId,
      cases,
    };
  }

  private groupCases(
    inspection: SyncPersistenceBootstrapInspection,
  ): SyncBootstrapOperatorReviewCase[] {
    const relationshipKeys = new Map<string, Set<string>>();
    const casesByRelationship = new Map<string, Set<string>>();
    for (const reviewCase of inspection.cases) {
      const keys = new Set(
        reviewCase.candidateRecordIds.map((candidateRecordId) =>
          this.pairingKey(
            reviewCase,
            candidateRecordId,
            inspection,
          )
        ),
      );
      if (keys.size === 0) {
        keys.add(
          `record:${reviewCase.systemId}:${reviewCase.externalId}`,
        );
      }
      relationshipKeys.set(reviewCase.caseId, keys);
      for (const key of keys) {
        const related = casesByRelationship.get(key) ?? new Set<string>();
        related.add(reviewCase.caseId);
        casesByRelationship.set(key, related);
      }
    }

    const parents = new Map(
      inspection.cases.map(({ caseId }) => [caseId, caseId]),
    );
    const find = (caseId: string): string => {
      const parent = parents.get(caseId) ?? caseId;
      if (parent === caseId) return caseId;
      const root = find(parent);
      parents.set(caseId, root);
      return root;
    };
    const union = (left: string, right: string) => {
      const leftRoot = find(left);
      const rightRoot = find(right);
      if (leftRoot !== rightRoot) parents.set(rightRoot, leftRoot);
    };
    for (const caseIds of casesByRelationship.values()) {
      const [first, ...rest] = caseIds;
      if (first === undefined) continue;
      for (const caseId of rest) union(first, caseId);
    }

    const componentKeys = new Map<string, Set<string>>();
    for (const reviewCase of inspection.cases) {
      const root = find(reviewCase.caseId);
      const keys = componentKeys.get(root) ?? new Set<string>();
      for (const key of relationshipKeys.get(reviewCase.caseId) ?? []) {
        keys.add(key);
      }
      componentKeys.set(root, keys);
    }
    return inspection.cases.map((reviewCase) => {
      const root = find(reviewCase.caseId);
      const key = JSON.stringify({
        bootstrapRunId: inspection.bootstrapRunId,
        relationships: [...(componentKeys.get(root) ?? [])].sort(),
      });
      return {
        ...reviewCase,
        caseGroupId:
          `case-group-${createHash('sha256').update(key).digest('hex')
            .slice(0, 16)}`,
        pairings: reviewCase.candidateRecordIds.map((candidateRecordId) =>
          resolveBootstrapPairing({
            reviewCaseSystemId: reviewCase.systemId,
            reviewCaseSystemRecordId: reviewCase.externalId,
            candidateSystemRecordId: candidateRecordId,
            sourceSystemId: inspection.sourceSystemId,
          })
        ),
      };
    });
  }

  private pairingKey(
    reviewCase: SyncBootstrapInspectionReviewCase,
    candidateRecordId: string,
    inspection: SyncPersistenceBootstrapInspection,
  ): string {
    const { sourceSystemRecordId, targetSystemRecordId } =
      resolveBootstrapPairing({
        reviewCaseSystemId: reviewCase.systemId,
        reviewCaseSystemRecordId: reviewCase.externalId,
        candidateSystemRecordId: candidateRecordId,
        sourceSystemId: inspection.sourceSystemId,
      });
    return `pairing:${JSON.stringify([
      sourceSystemRecordId,
      targetSystemRecordId,
    ])}`;
  }
}

type AsyncBootstrapPersistence = Extract<
  SyncBootstrapOperatorPersistence,
  { readonly asynchronous: true }
>;

function isAsyncBootstrapPersistence(
  persistence: SyncBootstrapOperatorPersistence,
): persistence is AsyncBootstrapPersistence {
  return 'asynchronous' in persistence && persistence.asynchronous === true;
}

function asAsyncBootstrapPersistence(
  persistence: SyncBootstrapOperatorPersistence,
): AsyncBootstrapPersistence {
  if (!isAsyncBootstrapPersistence(persistence)) {
    throw new Error('Async Bootstrap persistence was required');
  }
  return persistence;
}

type SyncBootstrapPersistence = Extract<
  SyncBootstrapOperatorPersistence,
  Pick<SyncPersistenceModule, SyncBootstrapOperatorMethods>
>;

function asSyncBootstrapPersistence(
  persistence: SyncBootstrapOperatorPersistence,
): SyncBootstrapPersistence {
  if (isAsyncBootstrapPersistence(persistence)) {
    throw new Error('Synchronous Bootstrap persistence was required');
  }
  return persistence;
}

function pairingDecision(
  kind: 'APPROVE_PAIRING' | 'REJECT_PAIRING',
  input: Omit<ApproveBootstrapMappingInput, 'bootstrapRunId'>,
  before: SyncPersistenceBootstrapInspection,
  after: SyncPersistenceBootstrapInspection,
): BootstrapMappingDecisionResult {
  const casesById = new Map(
    after.cases.map((reviewCase) => [reviewCase.caseId, reviewCase]),
  );
  const resolvedCaseCount = before.cases.filter((reviewCase) =>
    reviewCase.state === 'OPEN' &&
    casesById.get(reviewCase.caseId)?.state === 'RESOLVED',
  ).length;
  return {
    sourceSystemRecordId: input.sourceSystemRecordId,
    targetSystemRecordId: input.targetSystemRecordId,
    resolvedCaseCount,
    remainingPairings: after.cases
      .filter((reviewCase) =>
        reviewCase.state === 'OPEN' &&
        reviewCase.systemId === after.sourceSystemId,
      )
      .flatMap((reviewCase) =>
        reviewCase.candidateRecordIds
          .filter((targetSystemRecordId) =>
            kind !== 'REJECT_PAIRING' ||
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
