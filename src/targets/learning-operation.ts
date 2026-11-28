// SPDX-License-Identifier: Apache-2.0
import type { DeliveryOutcome } from './action-delivery-driver.js';

export function unsupportedLearningOperation(
  operation: string,
): DeliveryOutcome | undefined {
  if (operation === 'createEmployee' || operation === 'updateEmployee') {
    return undefined;
  }
  return {
    status: 'terminal_failure',
    message: `Unsupported Learning operation ${operation}`,
  };
}
