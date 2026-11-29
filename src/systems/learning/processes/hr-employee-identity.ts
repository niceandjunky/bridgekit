// SPDX-License-Identifier: Apache-2.0
import type {
  ProcessReactionAppClient,
} from '../../../engine/contracts/app-client.js';
import type {
  CanonicalEmployee,
} from '../../hr/events/employee.js';

export interface ResolvedHrEmployeeIdentity {
  readonly canonicalId: string;
  readonly needsMappingRekey: boolean;
}

export async function resolveHrEmployeeIdentity(
  appClient: ProcessReactionAppClient,
  employee: CanonicalEmployee,
): Promise<ResolvedHrEmployeeIdentity | null> {
  const generatedId = String(employee.systemRecordId);
  const canonicalId = await appClient.resolveCanonicalIdentity(
    'entity-employee',
    'hr',
    generatedId,
  );
  if (canonicalId !== null) {
    return {
      canonicalId: String(canonicalId),
      needsMappingRekey: false,
    };
  }
  if (employee.employeeId === undefined) {
    return null;
  }
  const legacyCanonicalId = await appClient.resolveCanonicalIdentity(
    'entity-employee',
    'hr',
    employee.employeeId,
  );
  return legacyCanonicalId === null
    ? null
    : {
        canonicalId: String(legacyCanonicalId),
        needsMappingRekey: true,
      };
}
