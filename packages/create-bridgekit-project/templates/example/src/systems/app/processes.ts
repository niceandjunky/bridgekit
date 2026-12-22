// SPDX-License-Identifier: Apache-2.0
import {
  SqliteHrEmployeeSource,
} from '../../drivers/sqlite/hr-employee-source.js';
import {
  pollHrEmployees as pollHrEmployeesFromSource,
  type PollHrEmployeesOptions as SourcePollOptions,
} from '../hr/sync/employee-polling.js';

export interface HrDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

export type PollHrEmployeesOptions =
  | SourcePollOptions
  | (Omit<SourcePollOptions, 'hrEmployeeSource'> & {
    hrDatabase: HrDatabase;
  });

export {
  EmployeeSchema,
  type Employee,
  type HrEmployeeSource,
  type PollHrEmployeesResult,
} from '../hr/sync/employee-polling.js';
export {
  createReconciliationProcess,
  reconcileEmployeeRecords,
  registerReconciliationProcess,
  type ReconciliationProcess,
  type ReconciliationProcessDependencies,
  type ReconciliationProcessRegistry,
  type ReconciliationResult,
  type ReconciliationSyncPolicy,
  type ReconciliationWorkerInterface,
} from './entities/employee-reconciliation.js';
export {
  createEmployeeBootstrapProcess,
  runEmployeeBootstrap,
  type EmployeeBootstrapProcess,
  type RunEmployeeBootstrapOptions,
} from './sync/employee-bootstrap.js';

export async function pollHrEmployees(options: PollHrEmployeesOptions) {
  if ('hrEmployeeSource' in options) {
    return pollHrEmployeesFromSource(options);
  }
  if ('hrPollingDriver' in options) {
    return pollHrEmployeesFromSource(options);
  }
  if (!('hrDatabase' in options)) {
    throw new Error('HR polling requires a source or database');
  }
  const { hrDatabase, ...dependencies } = options;
  return pollHrEmployeesFromSource({
    ...dependencies,
    hrEmployeeSource: new SqliteHrEmployeeSource(hrDatabase),
  });
}
