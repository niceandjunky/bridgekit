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
): BootstrapMappingDecisionResult {
  const { bootstrapRunId, ...intent } = input;
  return new SyncBootstrapOperatorService(database.sync)
    .approvePairing(
      PROCESS_NAME,
      intent,
      { bootstrapRunId },
    );
}

export function rejectBootstrapPairing(
  database: BootstrapCommandDatabase,
  input: ApproveBootstrapMappingInput,
): BootstrapMappingDecisionResult {
  const { bootstrapRunId, ...intent } = input;
  return new SyncBootstrapOperatorService(database.sync)
    .rejectPairing(
      PROCESS_NAME,
      intent,
      { bootstrapRunId },
    );
}

export function classifyBootstrapTargetOnly(
  database: BootstrapCommandDatabase,
  input: ClassifyBootstrapTargetOnlyInput,
): void {
  const { bootstrapRunId, ...intent } = input;
  new SyncBootstrapOperatorService(database.sync)
    .classifyTargetOnly(
      PROCESS_NAME,
      intent,
      { bootstrapRunId },
    );
}

export function activateBootstrapReview(
  database: BootstrapCommandDatabase,
  input: ActivateBootstrapReviewInput,
): ActivatedBootstrapReview {
  const { bootstrapRunId, ...intent } = input;
  const result = new SyncBootstrapOperatorService(database.sync)
    .activate(
      PROCESS_NAME,
      intent,
      { bootstrapRunId },
    );
  return {
    bootstrapRunId: result.bootstrapRunId,
    status: result.status,
    sourcePollingRunId: result.sourcePollingRunId,
    targetPollingRunId: result.targetPollingRunId,
  };
}
