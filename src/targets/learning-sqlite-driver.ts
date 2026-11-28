// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { z } from 'zod';
import type {
  ActionDeliveryDriver,
  DeliveryOutcome,
  DeliveryRequest,
} from './action-delivery-driver.js';

const createEmployeeSchema = z.object({
  employeeId: z.string().min(1),
  firstName: z.string().min(1),
  lastName: z.string().min(1),
  email: z.email(),
  department: z.string().min(1).optional(),
  startDate: z.string().min(1).optional(),
  managerId: z.union([z.string(), z.number()]).transform(String).optional(),
});

const updateEmployeeSchema = createEmployeeSchema
  .omit({
    employeeId: true,
    firstName: true,
    lastName: true,
    email: true,
  })
  .extend({
    firstName: z.string().min(1).optional(),
    lastName: z.string().min(1).optional(),
    email: z.email().optional(),
  })
  .refine(
    (payload) => Object.values(payload).some((value) => value !== undefined),
    { message: 'Employee update must include at least one changed field' },
  );

export interface LearningSqliteDriverOptions {
  connectionString: string;
  busyTimeoutMs?: number;
}

export class LearningSqliteDriver implements ActionDeliveryDriver {
  public constructor(private readonly options: LearningSqliteDriverOptions) {}

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    if (
      request.operation !== 'createEmployee'
      && request.operation !== 'updateEmployee'
    ) {
      return {
        status: 'terminal_failure',
        message: `Unsupported Learning operation ${request.operation}`,
      };
    }
    if (request.operation === 'updateEmployee' && !request.targetId) {
      return {
        status: 'terminal_failure',
        message: 'Learning employee update requires a resolved target identifier',
      };
    }
    let prepared:
      | {
        operation: 'createEmployee';
        payload: z.infer<typeof createEmployeeSchema>;
      }
      | {
        operation: 'updateEmployee';
        payload: z.infer<typeof updateEmployeeSchema>;
      };
    if (request.operation === 'createEmployee') {
      const parsed = createEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('payload', parsed.error);
      }
      prepared = { operation: 'createEmployee', payload: parsed.data };
    } else {
      const parsed = updateEmployeeSchema.safeParse(request.payload);
      if (!parsed.success) {
        return invalidPayload('update', parsed.error);
      }
      prepared = { operation: 'updateEmployee', payload: parsed.data };
    }

    let database: Database.Database;
    try {
      database = new Database(this.options.connectionString, {
        fileMustExist: true,
        ...(this.options.busyTimeoutMs !== undefined
          ? { timeout: this.options.busyTimeoutMs }
          : {}),
      });
    } catch (error) {
      return {
        status: 'retryable_failure',
        ambiguous: false,
        message: `Could not open Learning SQLite database: ${errorMessage(error)}`,
      };
    }

    try {
      return prepared.operation === 'createEmployee'
        ? this.createEmployee(database, prepared.payload)
        : this.updateEmployee(
          database,
          request.targetId ?? '',
          prepared.payload,
        );
    } catch (error) {
      return classifyDatabaseFailure(error);
    } finally {
      database.close();
    }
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

function classifyDatabaseFailure(error: unknown): DeliveryOutcome {
  const code = error instanceof Database.SqliteError ? error.code : undefined;
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED') {
    return {
      status: 'retryable_failure',
      ambiguous: false,
      message: `Learning SQLite database is busy: ${errorMessage(error)}`,
    };
  }
  if (
    code === 'SQLITE_CONSTRAINT'
    || code?.startsWith('SQLITE_CONSTRAINT_')
  ) {
    return {
      status: 'terminal_failure',
      message: `Learning SQLite rejected the Action: ${errorMessage(error)}`,
    };
  }
  if (code === 'SQLITE_ERROR' && isMissingSchemaError(error)) {
    return {
      status: 'terminal_failure',
      message: `Learning SQLite schema is invalid: ${errorMessage(error)}`,
    };
  }
  return {
    status: 'retryable_failure',
    ambiguous: true,
    message: `Learning SQLite delivery failed ambiguously: ${errorMessage(error)}`,
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isMissingSchemaError(error: unknown): boolean {
  const message = errorMessage(error).toLowerCase();
  return message.includes('no such table')
    || message.includes('no such column')
    || message.includes('has no column named');
}

function invalidPayload(label: 'payload' | 'update', error: z.ZodError): DeliveryOutcome {
  return {
    status: 'terminal_failure',
    message: `Invalid Learning employee ${label}: ${z.prettifyError(error)}`,
  };
}
