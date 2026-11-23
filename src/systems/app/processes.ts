import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';

export const EmployeeSchema = z.object({
  id: z.string().trim().min(1),
  email: z.string().trim().email().optional(),
  firstName: z.string().trim().optional(),
  lastName: z.string().trim().optional(),
});

export type Employee = z.infer<typeof EmployeeSchema>;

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

export interface HrDatabase {
  prepare(sql: string): {
    all(...params: unknown[]): unknown[];
  };
}

export interface PollHrEmployeesOptions {
  appDatabase: Database.Database;
  hrDatabase: HrDatabase;
  syncRunId?: string;
}

export interface PollHrEmployeesResult {
  syncRunId: string;
  recordCount: number;
  status: 'SUCCESS';
}

export interface HrEmployeePollingDependencies {
  appDatabase: Database.Database;
  hrDatabase: HrDatabase;
  syncRunId?: string;
}

const HR_SYSTEM_ID = 'system-hr';
const EMPLOYEE_ENTITY_ID = 'entity-employee';

function ensureAppEntityRecords(appDatabase: Database.Database): void {
  appDatabase.prepare(`
    INSERT INTO systems (id, name, type, enabled)
    VALUES (?, 'HR', 'postgres', 1)
    ON CONFLICT(id) DO NOTHING
  `).run(HR_SYSTEM_ID);

  appDatabase.prepare(`
    INSERT INTO entities (id, name, zod_schema)
    VALUES (?, 'Employee', ?)
    ON CONFLICT(id) DO NOTHING
  `).run(
    EMPLOYEE_ENTITY_ID,
    JSON.stringify({
      identifierFields: ['email'],
      externalIdField: 'id',
    }),
  );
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

    ensureAppEntityRecords(options.appDatabase);

    options.appDatabase.prepare(`
      INSERT INTO polling_runs (
        id, system_id, entity_id, record_count, status
      ) VALUES (?, ?, ?, 0, 'RUNNING')
    `).run(pollingRunId, HR_SYSTEM_ID, EMPLOYEE_ENTITY_ID);

    const rows = options.hrDatabase.prepare(
      'SELECT * FROM employees',
    ).all() as Array<Record<string, unknown>>;

    const employees = rows.map((row) => EmployeeSchema.parse({
      id: row.id,
      email: row.email,
      firstName: row.firstName ?? row.first_name,
      lastName: row.lastName ?? row.last_name,
    }));

    const insertSyncLog = options.appDatabase.prepare(`
      INSERT INTO sync_logs (
        id, system_id, entity_id, external_id, identifier, payload, sync_run_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(system_id, entity_id, external_id, sync_run_id)
      DO NOTHING
    `);

    const writeRun = options.appDatabase.transaction(() => {
      for (const employee of employees) {
        insertSyncLog.run(
          randomUUID(),
          HR_SYSTEM_ID,
          EMPLOYEE_ENTITY_ID,
          employee.id,
          employee.email ?? null,
          JSON.stringify(employee),
          syncRunId,
        );
      }

      options.appDatabase.prepare(`
        UPDATE polling_runs
        SET record_count = ?, status = 'SUCCESS', completed_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(employees.length, pollingRunId);
    });
    writeRun();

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
        options.appDatabase.prepare(`
          UPDATE polling_runs
          SET status = 'FAILED',
              error_message = ?,
              completed_at = CURRENT_TIMESTAMP
          WHERE id = ?
        `).run(pollingError.message, pollingRunId);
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
