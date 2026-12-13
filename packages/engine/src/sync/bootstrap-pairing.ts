// SPDX-License-Identifier: Apache-2.0
import type { SyncBootstrapPairing } from '../persistence/index.js';

interface BootstrapPairingCandidate {
  reviewCaseSystemId: string;
  reviewCaseSystemRecordId: string;
  candidateSystemRecordId: string;
  sourceSystemId: string;
}

export function resolveBootstrapPairing({
  reviewCaseSystemId,
  reviewCaseSystemRecordId,
  candidateSystemRecordId,
  sourceSystemId,
}: BootstrapPairingCandidate): SyncBootstrapPairing {
  return reviewCaseSystemId === sourceSystemId
    ? {
        sourceSystemRecordId: reviewCaseSystemRecordId,
        targetSystemRecordId: candidateSystemRecordId,
      }
    : {
        sourceSystemRecordId: candidateSystemRecordId,
        targetSystemRecordId: reviewCaseSystemRecordId,
      };
}
