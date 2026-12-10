// SPDX-License-Identifier: Apache-2.0
import type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
  SyncPersistenceModule,
} from '@niceandjunky/bridgekit-engine';
import {
  requireSyncBootstrapOperatorResult,
  SyncBootstrapOperatorService,
} from '@niceandjunky/bridgekit-engine';

export type {
  ActivateBootstrapReviewInput,
  ActivatedBootstrapReview,
  ApproveBootstrapMappingInput,
  BootstrapMappingDecisionResult,
  ClassifyBootstrapTargetOnlyInput,
} from '@niceandjunky/bridgekit-engine';

const PROCESS_NAME = 'hr-employees-learning';

interface BootstrapCommandDatabase {
  readonly sync: SyncPersistenceModule;
}

export function approveBootstrapMapping(
  database: BootstrapCommandDatabase,
  input: ApproveBootstrapMappingInput,
  expectedRevision?: string,
): BootstrapMappingDecisionResult {
  const { bootstrapRunId, ...intent } = input;
  return requireSyncBootstrapOperatorResult(
    new SyncBootstrapOperatorService(database.sync).execute({
      kind: 'APPROVE_PAIRING',
      processName: PROCESS_NAME,
      input: intent,
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  ).review;
}

export function rejectBootstrapPairing(
  database: BootstrapCommandDatabase,
  input: ApproveBootstrapMappingInput,
  expectedRevision?: string,
): BootstrapMappingDecisionResult {
  const { bootstrapRunId, ...intent } = input;
  return requireSyncBootstrapOperatorResult(
    new SyncBootstrapOperatorService(database.sync).execute({
      kind: 'REJECT_PAIRING',
      processName: PROCESS_NAME,
      input: intent,
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  ).review;
}

export function classifyBootstrapTargetOnly(
  database: BootstrapCommandDatabase,
  input: ClassifyBootstrapTargetOnlyInput,
  expectedRevision?: string,
): void {
  const { bootstrapRunId, ...intent } = input;
  requireSyncBootstrapOperatorResult(
    new SyncBootstrapOperatorService(database.sync).execute({
      kind: 'CLASSIFY_TARGET_ONLY',
      processName: PROCESS_NAME,
      input: intent,
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  );
}

export async function activateBootstrapReview(
  database: BootstrapCommandDatabase,
  input: ActivateBootstrapReviewInput,
  expectedRevision?: string,
): Promise<ActivatedBootstrapReview> {
  const { bootstrapRunId, ...intent } = input;
  const result = requireSyncBootstrapOperatorResult(
    await new SyncBootstrapOperatorService(database.sync).execute({
      kind: 'ACTIVATE',
      processName: PROCESS_NAME,
      input: intent,
      bootstrapRunId,
      ...(expectedRevision === undefined ? {} : { expectedRevision }),
    }),
  );
  return {
    bootstrapRunId: result.bootstrapRunId,
    status: result.status,
    sourcePollingRunId: result.sourcePollingRunId,
    targetPollingRunId: result.targetPollingRunId,
  };
}
