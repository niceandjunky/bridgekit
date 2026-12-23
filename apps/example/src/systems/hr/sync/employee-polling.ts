// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'crypto';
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
import {
  pollEmployeeSnapshot,
  type EmployeeSnapshotPersistence,
} from '../../app/sync/employee-snapshot.js';
import type {
  DatabaseConnectionType,
} from '@niceandjunky/bridgekit-engine';
import type {
  PollingDriver,
  PollingCheckpoint,
} from './polling-driver.js';

export const EmployeeSchema = hrEmployeeRecordSchema;
export type Employee = HrEmployeeRecord;

export interface HrEmployeeSource {
  listEmployees():
    | readonly Record<string, unknown>[]
    | Promise<readonly Record<string, unknown>[]>;
}

export interface PollHrEmployeesOptions {
  appDatabase: EmployeeSnapshotPersistence;
  hrEmployeeSource?: HrEmployeeSource;
  hrPollingDriver?: PollingDriver;
  connectionType?: DatabaseConnectionType | 'api';
  syncRunId?: string;
  allowEmptySnapshot?: boolean;
  preserveMappings?: boolean;
}

export interface PollHrEmployeesResult {
  syncRunId: string;
  pollingRunId: string;
  recordCount: number;
  status: 'SUCCESS';
}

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
  const hrPollingDriver = options.hrPollingDriver;
  const hrEmployeeSource: HrEmployeeSource =
    hrPollingDriver === undefined
      ? requireLegacySource(options)
      : { listEmployees: async () => [] };
  const snapshot = await pollEmployeeSnapshot({
    appDatabase: options.appDatabase,
    source: hrEmployeeSource,
    systemId: HR_SYSTEM_ID,
    systemName: 'HR',
    connectionType: options.connectionType ?? 'postgres',
    entityId: EMPLOYEE_ENTITY_ID,
    syncRunId,
    failureName: 'HR employee polling failed',
    emptySnapshotMessage: 'HR Employee snapshot is empty',
    allowEmptySnapshot: options.allowEmptySnapshot,
    preserveMappings: options.preserveMappings,
    mapRecords: mapHrEmployeeRows,
    ...(hrPollingDriver === undefined
      ? {}
      : {
          loadPage: async (checkpoint?: PollingCheckpoint) => {
            const page = await hrPollingDriver.pollPage(checkpoint);
            return {
              records: mapHrEmployeeRows(page.records),
              ...(page.nextCheckpoint === undefined
                ? {}
                : { nextCheckpoint: page.nextCheckpoint }),
              ...(page.diagnostics === undefined
                ? {}
                : { diagnostics: page.diagnostics }),
            };
          },
        }),
  });
  return {
    syncRunId,
    pollingRunId: snapshot.pollingRunId,
    recordCount: snapshot.recordCount,
    status: 'SUCCESS',
  };
}

function mapHrEmployeeRows(
  rows: readonly Record<string, unknown>[],
) {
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
      version: row.version ?? row.source_version,
      updatedAt: row.updatedAt ?? row.updated_at,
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
    return employees.map((employee) => ({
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
          ...(employee.version === undefined
            ? {}
            : { sourceVersion: {
                kind: 'integer' as const,
                value: String(employee.version),
              } }),
          ...(employee.version !== undefined ||
            employee.updatedAt === undefined
            ? {}
            : { sourceVersion: {
                kind: 'timestamp' as const,
                value: employee.updatedAt,
              } }),
        },
      }));
}

function requireLegacySource(
  options: PollHrEmployeesOptions,
): HrEmployeeSource {
  if (options.hrEmployeeSource === undefined) {
    throw new Error(
      'HR polling requires hrEmployeeSource or hrPollingDriver',
    );
  }
  return options.hrEmployeeSource;
}
