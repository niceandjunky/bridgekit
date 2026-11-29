// SPDX-License-Identifier: Apache-2.0
export interface EmployeeAbsence {
  internalId: string;
  sourceExternalId: string;
  targetExternalId: string;
}

export function planEmployeeAbsences(
  database: {
    planEmployeeAbsences?(
      entityId: string,
      sourceSystemId: string,
      targetSystemId: string,
      pollingRunId: string,
      presentExternalIds: readonly string[],
    ): EmployeeAbsence[];
  },
  input: {
    pollingRunId: string;
    presentExternalIds: readonly string[];
  },
): EmployeeAbsence[] {
  if (database.planEmployeeAbsences === undefined) {
    throw new Error('HR Employee absence planning is unavailable');
  }
  return database.planEmployeeAbsences(
    'entity-employee',
    'system-hr',
    'system-learning',
    input.pollingRunId,
    input.presentExternalIds,
  );
}
