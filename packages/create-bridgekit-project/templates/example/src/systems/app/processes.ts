// SPDX-License-Identifier: Apache-2.0
export {
  EmployeeSchema,
  pollHrEmployees,
  type Employee,
  type PollHrEmployeesOptions,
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
