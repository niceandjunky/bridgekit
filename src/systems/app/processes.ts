// SPDX-License-Identifier: Apache-2.0
export {
  EmployeeSchema,
  createHrEmployeePollingProcess,
  hrEmployeePollingProcess,
  pollHrEmployees,
  registerPollingProcess,
  type Employee,
  type HrDatabase,
  type HrEmployeePollingDependencies,
  type PollHrEmployeesOptions,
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
