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
  return resolveHrIdentity(
    appClient,
    employee.systemRecordId,
    employee.legacyEmployeeId ?? employee.employeeId,
  );
}

export async function resolveHrManagerIdentity(
  appClient: ProcessReactionAppClient,
  systemRecordId: number,
  legacyEmployeeId?: string,
): Promise<ResolvedHrEmployeeIdentity | null> {
  return resolveHrIdentity(appClient, systemRecordId, legacyEmployeeId);
}

async function resolveHrIdentity(
  appClient: ProcessReactionAppClient,
  systemRecordId: number,
  legacyEmployeeId?: string,
): Promise<ResolvedHrEmployeeIdentity | null> {
  const generatedId = String(systemRecordId);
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
  if (legacyEmployeeId === undefined) {
    return null;
  }
  const legacyKeys = [...new Set([
    legacyEmployeeId,
    legacyEmployeeId.trim().toLowerCase(),
  ])];
  for (const legacyKey of legacyKeys) {
    const legacyCanonicalId = await appClient.resolveCanonicalIdentity(
      'entity-employee',
      'hr',
      legacyKey,
    );
    if (legacyCanonicalId !== null) {
      return {
        canonicalId: String(legacyCanonicalId),
        needsMappingRekey: true,
      };
    }
  }
  return null;
}
