// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type Database from 'better-sqlite3';
import {
  SqliteDriver,
  type SqliteDriverOptions,
  type SqliteFailure,
} from '@niceandjunky/bridgekit-baseline';
import type {
  ActionDeliveryDriver,
  DeliveryOutcome,
  DeliveryRequest,
} from '../../engine/contracts/action-delivery-driver.js';
import { unsupportedLearningOperation } from './learning-operation.js';

const createEmployeeSchema = z.object({
  employeeId: z.string().min(1).optional(),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.email(),
  department: z.string().min(1).optional(),
  startDate: z.string().min(1).optional(),
  managerId: z.union([z.string(), z.number()]).transform(String).optional(),
});

const updateEmployeeSchema = createEmployeeSchema
  .partial()
  .extend({
    managerId: z.union([
      z.string(),
      z.number(),
    ]).transform(String).nullable().optional(),
    active: z.coerce.number().int().min(0).max(1).optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: 'Employee update must include at least one changed field' },
  );

const deactivateEmployeeSchema = z.object({}).passthrough();

export type LearningSqliteDriverOptions = SqliteDriverOptions;

export class LearningSqliteDriver implements ActionDeliveryDriver {
  private readonly sqlite: SqliteDriver;

  public constructor(options: LearningSqliteDriverOptions) {
    this.sqlite = new SqliteDriver(options);
  }

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    const unsupported = unsupportedLearningOperation(request.operation);
    if (unsupported !== undefined) {
      return unsupported;
    }
    if (
      request.operation !== 'learning.createEmployee'
      && !request.targetId
    ) {
      return {
        status: 'terminal_failure',
        message: request.operation === 'learning.updateEmployee'
          ? 'Learning employee update requires a resolved target identifier'
          : 'Learning employee deactivation requires a resolved target identifier',
      };
    }
    let prepared:
      | {
        operation: 'learning.createEmployee';
        payload: z.infer<typeof createEmployeeSchema>;
      }
      | {
        operation: 'learning.updateEmployee';
        payload: z.infer<typeof updateEmployeeSchema>;
      }
      | {
        operation: 'learning.deactivateEmployee';
        payload: z.infer<typeof deactivateEmployeeSchema>;
      };
    if (request.operation === 'learning.createEmployee') {
      const parsed = createEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('payload', parsed.error);
      }
      prepared = { operation: 'learning.createEmployee', payload: parsed.data };
    } else if (request.operation === 'learning.updateEmployee') {
      const parsed = updateEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('update', parsed.error);
      }
      prepared = { operation: 'learning.updateEmployee', payload: parsed.data };
    } else {
      const parsed = deactivateEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('deactivation', parsed.error);
      }
      prepared = {
        operation: 'learning.deactivateEmployee',
        payload: parsed.data,
      };
    }

    const outcome = this.sqlite.execute((database) => {
      const schemaFailure = validateEmployeeSchema(
        database,
        prepared.operation === 'learning.deactivateEmployee',
      );
      if (schemaFailure !== undefined) {
        return schemaFailure;
      }
      return prepared.operation === 'learning.createEmployee'
        ? this.createEmployee(database, prepared.payload)
        : prepared.operation === 'learning.updateEmployee'
          ? this.updateEmployee(
            database,
            request.targetId ?? '',
            prepared.payload,
          )
          : this.deactivateEmployee(database, request.targetId ?? '');
    });
    return outcome.ok ? outcome.value : learningSqliteFailure(outcome);
  }

  private createEmployee(
    database: Database.Database,
    payload: z.infer<typeof createEmployeeSchema>,
  ): DeliveryOutcome {
    const result = database.prepare(`
      INSERT INTO employees (
        employeeId,
        firstName,
        lastName,
        email,
        department,
        startDate,
        managerId
      ) VALUES (
        @employeeId,
        @firstName,
        @lastName,
        @email,
        @department,
        @startDate,
        @managerId
      )
    `).run({
      ...payload,
      employeeId: payload.employeeId ?? null,
      department: payload.department ?? null,
      startDate: payload.startDate ?? null,
      managerId: payload.managerId ?? null,
    });

    return {
      status: 'success',
      externalId: String(result.lastInsertRowid),
      transportMetadata: {
        transport: 'sqlite',
        changes: result.changes,
      },
    };
  }

  private updateEmployee(
    database: Database.Database,
    targetId: string,
    payload: z.infer<typeof updateEmployeeSchema>,
  ): DeliveryOutcome {
    const assignments = Object.entries(payload)
      .filter((entry) => entry[1] !== undefined)
      .map(([column]) => `${column} = @${column}`);
    const result = database.prepare(`
      UPDATE employees
      SET ${assignments.join(', ')}
      WHERE id = @targetId
    `).run({
      ...payload,
      targetId,
    });
    if (result.changes === 0) {
      return {
        status: 'terminal_failure',
        message: `Learning employee ${targetId} does not exist`,
        transportMetadata: {
          transport: 'sqlite',
          changes: 0,
        },
      };
    }
    return {
      status: 'success',
      transportMetadata: {
        transport: 'sqlite',
        changes: result.changes,
      },
    };
  }

  private deactivateEmployee(
    database: Database.Database,
    targetId: string,
  ): DeliveryOutcome {
    const result = database.prepare(`
      UPDATE employees
      SET active = 0
      WHERE id = @targetId
    `).run({ targetId });
    return {
      status: 'success',
      transportMetadata: {
        transport: 'sqlite',
        changes: result.changes,
      },
    };
  }
}

function learningSqliteFailure(failure: SqliteFailure): DeliveryOutcome {
  if (
    failure.code === 'SQLITE_CONSTRAINT'
    || failure.code?.startsWith('SQLITE_CONSTRAINT_')
  ) {
    return {
      status: 'terminal_failure',
      message: `Learning SQLite rejected the Action: ${failure.detail}`,
    };
  }
  return {
    status: 'retryable_failure',
    ambiguous: failure.ambiguous,
    message: failure.kind === 'open'
      ? `Could not open Learning SQLite database: ${failure.detail}`
      : failure.kind === 'busy' || failure.kind === 'locked'
        ? `Learning SQLite database is ${failure.kind}: ${failure.detail}`
        : `Learning SQLite delivery failed ambiguously: ${failure.detail}`,
  };
}

function validateEmployeeSchema(
  database: Database.Database,
  requiresActive: boolean,
): DeliveryOutcome | undefined {
  const columns = database.prepare(`
    SELECT name
    FROM pragma_table_info('employees')
  `).all() as Array<{ name: string }>;
  if (columns.length === 0) {
    return {
      status: 'terminal_failure',
      message: 'Learning SQLite schema is invalid: no such table: employees',
    };
  }

  const presentColumns = new Set(columns.map(({ name }) => name));
  const requiredColumns = [
    'id',
    'employeeId',
    'firstName',
    'lastName',
    'email',
    'department',
    'startDate',
    'managerId',
  ];
  if (requiresActive) {
    requiredColumns.push('active');
  }
  const missingColumn = requiredColumns.find(
    (column) => !presentColumns.has(column),
  );
  if (missingColumn !== undefined) {
    return {
      status: 'terminal_failure',
      message: `Learning SQLite schema is invalid: no column named ${missingColumn}`,
    };
  }
  return undefined;
}

function invalidPayload(
  label: 'payload' | 'update' | 'deactivation',
  error: z.ZodError,
): DeliveryOutcome {
  return {
    status: 'terminal_failure',
    message: `Invalid Learning employee ${label}: ${z.prettifyError(error)}`,
  };
}
