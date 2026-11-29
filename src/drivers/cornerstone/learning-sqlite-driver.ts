// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type Database from 'better-sqlite3';
import {
  SqliteDriver,
  type SqliteDriverOptions,
  type SqliteFailure,
} from '../sqlite/sqlite-driver.js';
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
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: 'Employee update must include at least one changed field' },
  );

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
    if (request.operation === 'learning.updateEmployee' && !request.targetId) {
      return {
        status: 'terminal_failure',
        message: 'Learning employee update requires a resolved target identifier',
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
      };
    if (request.operation === 'learning.createEmployee') {
      const parsed = createEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('payload', parsed.error);
      }
      prepared = { operation: 'learning.createEmployee', payload: parsed.data };
    } else {
      const parsed = updateEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('update', parsed.error);
      }
      prepared = { operation: 'learning.updateEmployee', payload: parsed.data };
    }

    const outcome = this.sqlite.execute((database) => {
      const schemaFailure = validateEmployeeSchema(database);
      if (schemaFailure !== undefined) {
        return schemaFailure;
      }
      return prepared.operation === 'learning.createEmployee'
        ? this.createEmployee(database, prepared.payload)
        : this.updateEmployee(
          database,
          request.targetId ?? '',
          prepared.payload,
        );
    });
    return outcome.ok ? outcome.value : learningSqliteFailure(outcome);
  }

  private createEmployee(
    database: Database.Database,
    payload: z.infer<typeof createEmployeeSchema>,
  ): DeliveryOutcome {
    if (payload.employeeId === undefined) {
      return {
        status: 'terminal_failure',
        message: 'Learning SQLite requires employeeId for creation',
      };
    }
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
      employeeId: payload.employeeId,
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
      .filter((entry): entry is [string, string] => entry[1] !== undefined)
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

function invalidPayload(label: 'payload' | 'update', error: z.ZodError): DeliveryOutcome {
  return {
    status: 'terminal_failure',
    message: `Invalid Learning employee ${label}: ${z.prettifyError(error)}`,
  };
}
