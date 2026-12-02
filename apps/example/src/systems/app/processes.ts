// SPDX-License-Identifier: Apache-2.0
import {
  SqliteHrEmployeeSource,
} from '../../drivers/sqlite/hr-employee-source.js';
import {
  createHrEmployeePollingProcess as createHrEmployeePollingProcessFromSource,
  pollHrEmployees as pollHrEmployeesFromSource,
  type HrEmployeePollingDependencies as SourceDependencies,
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

export type HrEmployeePollingDependencies =
  | SourceDependencies
  | (Omit<SourceDependencies, 'hrEmployeeSource'> & {
    hrDatabase: HrDatabase;
  });

export {
  EmployeeSchema,
  hrEmployeePollingProcess,
  registerPollingProcess,
  type Employee,
  type HrEmployeeSource,
  type PollHrEmployeesResult,
  type PollingProcess,
  type PollingProcessRegistry,
  type PollingWorkerInterface,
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
  const { hrDatabase, ...dependencies } = options;
  return pollHrEmployeesFromSource({
    ...dependencies,
    hrEmployeeSource: new SqliteHrEmployeeSource(hrDatabase),
  });
}

export function createHrEmployeePollingProcess(
  dependencies: HrEmployeePollingDependencies,
  intervalMs = 21600000,
) {
  if ('hrEmployeeSource' in dependencies) {
    return createHrEmployeePollingProcessFromSource(
      dependencies,
      intervalMs,
    );
  }
  const { hrDatabase, ...sourceDependencies } = dependencies;
  return createHrEmployeePollingProcessFromSource({
    ...sourceDependencies,
    hrEmployeeSource: new SqliteHrEmployeeSource(hrDatabase),
  }, intervalMs);
}
