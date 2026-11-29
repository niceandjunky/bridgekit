// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
import type {
  PollingPersistence,
} from '../../../engine/contracts/polling-persistence.js';
import {
  hrEmployeeRecordSchema,
  type HrEmployeeRecord,
} from '../entities/employee.js';
import {
  deriveEmployeeMatchingRules,
  getIdentityFields,
  normaliseIdentityValue,
} from '../../app/entities/employee.js';
import {
  getPersonEmployeeRegistry,
} from '../../contracts/person-employee.registry.js';

export const EmployeeSchema = hrEmployeeRecordSchema;
export type Employee = HrEmployeeRecord;

export interface PollingProcess {
  name: string;
  intervalMs: number;
  run(): Promise<void>;
}

export type PollingProcessRegistry = Map<
  string,
  PollingProcess
>;

export type PollingWorkerInterface = PollingProcess;

export interface HrEmployeeSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface PollHrEmployeesOptions {
  appDatabase: PollingPersistence;
  hrEmployeeSource: HrEmployeeSource;
  syncRunId?: string;
  allowEmptySnapshot?: boolean;
}

export interface PollHrEmployeesResult {
  syncRunId: string;
  recordCount: number;
  status: 'SUCCESS';
}

export interface HrEmployeePollingDependencies {
  appDatabase: PollingPersistence;
  hrEmployeeSource: HrEmployeeSource;
  syncRunId?: string;
  allowEmptySnapshot?: boolean;
}

export interface LearningEmployeePollingOptions {
  appDatabase: PollingPersistence;
  learningEmployeeSource: HrEmployeeSource;
  syncRunId: string;
  allowEmptySnapshot?: boolean;
}

const LEARNING_SYSTEM_ID = 'system-learning';

const HR_SYSTEM_ID = 'system-hr';
const EMPLOYEE_ENTITY_ID = 'entity-employee';
const HR_EMPLOYEE_MATCHING_RULES = deriveEmployeeMatchingRules(
  getPersonEmployeeRegistry(),
);

function projectHrEmployeeIdentity(
  employee: HrEmployeeRecord,
): Record<string, unknown> {
  const sourceValues: Record<string, unknown> = {
    employeeId: employee.employeeId,
    email: employee.email,
    firstName: employee.firstName,
    lastName: employee.lastName,
  };
  return Object.fromEntries(
    getIdentityFields(HR_EMPLOYEE_MATCHING_RULES).map((field) => [
      field,
      normaliseIdentityValue(
        sourceValues[field],
        HR_EMPLOYEE_MATCHING_RULES.normalisation?.[field],
      ),
    ]),
  );
}

function getMappingExternalIdAliases(employee: HrEmployeeRecord): string[] {
  return [employee.legacyEmployeeId, employee.employeeId]
    .filter((value): value is string => value !== undefined)
    .flatMap((value) => [
      value,
      value.trim().toLowerCase(),
    ]);
}

export async function pollHrEmployees(
  options: PollHrEmployeesOptions,
): Promise<PollHrEmployeesResult> {
  const syncRunId = options.syncRunId ?? randomUUID();
  const pollingRunId = randomUUID();

  try {
    if (!options.appDatabase.open) {
      throw new Error('APP database is unavailable');
    }

    options.appDatabase.ensurePollingEntities(
      {
        id: HR_SYSTEM_ID,
        name: 'HR',
        connectionType: 'postgres',
      },
      {
        id: EMPLOYEE_ENTITY_ID,
        name: 'Employee',
        schema: {
          identifierFields: ['employeeId', 'email'],
          externalIdField: 'id',
        },
      },
    );
    options.appDatabase.beginPollingRun(
      pollingRunId,
      HR_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
    );

    const rows = await options.hrEmployeeSource.listEmployees();
    if (rows.length === 0 && options.allowEmptySnapshot !== true) {
      throw new Error('HR Employee snapshot is empty');
    }

    const employees = rows.map((row) => EmployeeSchema.parse({
      id: row.id,
      employeeId: row.employeeId ?? row.employee_id,
      legacyEmployeeId: row.employeeId ?? row.employee_id,
      email: row.email,
      firstName: row.firstName ?? row.first_name,
      lastName: row.lastName ?? row.last_name,
      department: row.department,
      startDate: row.startDate ?? row.start_date,
      managerId: row.managerId ?? row.manager_id,
    }));
    const sourceIds = new Set<number>();
    for (const employee of employees) {
      if (sourceIds.has(employee.id)) {
        throw new Error(
          `Duplicate HR Employee source record ID: ${employee.id}`,
        );
      }
      sourceIds.add(employee.id);
    }

    options.appDatabase.completePollingRun(
      pollingRunId,
      HR_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
      syncRunId,
      employees.map((employee) => ({
        id: randomUUID(),
        externalId: String(employee.id),
        identifier: employee.email ?? null,
        mappingExternalIdAliases: getMappingExternalIdAliases(employee),
        identityProjection: projectHrEmployeeIdentity(employee),
        transferProjection: {
          employeeId: employee.employeeId,
          email: employee.email,
          firstName: employee.firstName,
          lastName: employee.lastName,
          department: employee.department,
          startDate: employee.startDate,
          managerId: employee.managerId,
        },
        sourceRepresentation: employee,
        observationMetadata: {
          observedAt: new Date().toISOString(),
        },
      })),
    );

    return {
      syncRunId,
      recordCount: employees.length,
      status: 'SUCCESS',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error ? error : new Error(message);
    const pollingError = new Error(`HR employee polling failed: ${message}`, {
      cause,
    });

    if (options.appDatabase.open) {
      try {
        options.appDatabase.failPollingRun(
          pollingRunId,
          pollingError.message,
        );
      } catch {
        // Preserve the original polling failure if APP logging also fails.
      }
    }

    throw pollingError;
  }
}

export const hrEmployeePollingProcess: Omit<PollingProcess, 'intervalMs'> = {
  name: 'hr-employees',
  run: async () => {
    throw new Error('Configure hrEmployeePollingProcess via createHrEmployeePollingProcess');
  },
};

export async function pollLearningEmployees(
  options: LearningEmployeePollingOptions,
): Promise<PollHrEmployeesResult> {
  const pollingRunId = randomUUID();

  try {
    if (!options.appDatabase.open) {
      throw new Error('APP database is unavailable');
    }
    options.appDatabase.ensurePollingEntities(
      {
        id: LEARNING_SYSTEM_ID,
        name: 'Learning',
        connectionType: 'api',
      },
      {
        id: EMPLOYEE_ENTITY_ID,
        name: 'Employee',
        schema: {
          identifierFields: ['employeeId', 'email'],
          externalIdField: 'id',
        },
      },
    );
    options.appDatabase.beginPollingRun(
      pollingRunId,
      LEARNING_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
    );

    const rows = await options.learningEmployeeSource.listEmployees();
    if (rows.length === 0 && options.allowEmptySnapshot !== true) {
      throw new Error('Learning Employee snapshot is empty');
    }
    const externalIds = new Set<string>();
    const records = rows.map((row) => {
      const externalIdValue = row.id;
      if (
        (typeof externalIdValue !== 'string' &&
          typeof externalIdValue !== 'number') ||
        String(externalIdValue).trim().length === 0
      ) {
        throw new Error('Learning Employee source record requires an ID');
      }
      const externalId = String(externalIdValue).trim();
      if (externalIds.has(externalId)) {
        throw new Error(
          `Duplicate Learning Employee source record ID: ${externalId}`,
        );
      }
      externalIds.add(externalId);
      return {
        id: randomUUID(),
        externalId,
        identifier: typeof row.email === 'string' ? row.email : null,
        mappingExternalIdAliases: [externalId],
        identityProjection: projectLearningIdentity(row),
        transferProjection: pickLearningTransfer(row),
        sourceRepresentation: row,
        observationMetadata: {
          observedAt: new Date().toISOString(),
        },
      };
    });
    options.appDatabase.completePollingRun(
      pollingRunId,
      LEARNING_SYSTEM_ID,
      EMPLOYEE_ENTITY_ID,
      options.syncRunId,
      records,
    );
    return {
      syncRunId: options.syncRunId,
      recordCount: records.length,
      status: 'SUCCESS',
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error ? error : new Error(message);
    const pollingError = new Error(
      `Learning employee polling failed: ${message}`,
      { cause },
    );
    if (options.appDatabase.open) {
      try {
        options.appDatabase.failPollingRun(
          pollingRunId,
          pollingError.message,
        );
      } catch {
        // Preserve the original polling failure if APP logging also fails.
      }
    }
    throw pollingError;
  }
}

function projectLearningIdentity(
  row: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    getIdentityFields(HR_EMPLOYEE_MATCHING_RULES).map((field) => [
      field,
      normaliseIdentityValue(
        row[field],
        HR_EMPLOYEE_MATCHING_RULES.normalisation?.[field],
      ),
    ]),
  );
}

function pickLearningTransfer(
  row: Record<string, unknown>,
): Record<string, unknown> {
  const fields = [
    'employeeId',
    'email',
    'firstName',
    'lastName',
    'department',
    'startDate',
    'managerId',
  ];
  return Object.fromEntries(
    fields
      .filter((field) => row[field] !== undefined)
      .map((field) => [field, row[field]]),
  );
}

export function createHrEmployeePollingProcess(
  dependencies: HrEmployeePollingDependencies,
  intervalMs = 21600000,
): PollingProcess {
  return {
    name: 'hr-employees',
    intervalMs,
    run: async () => {
      await pollHrEmployees(dependencies);
    },
  };
}

export function registerPollingProcess(
  registry: PollingProcessRegistry,
  process: Omit<PollingProcess, 'intervalMs'>,
  intervalMs: number,
): PollingProcess {
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Polling interval must be a positive integer');
  }

  const registered: PollingProcess = {
    ...process,
    intervalMs,
  };
  registry.set(process.name, registered);
  return registered;
}
