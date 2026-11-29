// SPDX-License-Identifier: Apache-2.0
import type { DeliveryOutcome } from '../../engine/contracts/action-delivery-driver.js';

export function unsupportedLearningOperation(
  operation: string,
): DeliveryOutcome | undefined {
  if (
    operation === 'learning.createEmployee'
    || operation === 'learning.updateEmployee'
    || operation === 'learning.deactivateEmployee'
  ) {
    return undefined;
  }
  return {
    status: 'terminal_failure',
    message: `Unsupported Learning operation ${operation}`,
  };
}
