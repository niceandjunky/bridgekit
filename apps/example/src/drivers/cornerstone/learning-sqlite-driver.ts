// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  DatabaseAdapterError,
} from '@niceandjunky/bridgekit-baseline';
import type {
  ActionDeliveryDriver,
  DatabaseAdapterSession,
  DatabaseAdapterTransaction,
  DeliveryOutcome,
  DeliveryRequest,
} from '@niceandjunky/bridgekit-engine';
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

export interface LearningSqliteDriverOptions {
  databaseSession?: DatabaseAdapterSession;
  mockOutbound?: boolean;
}

export class LearningSqliteDriver implements ActionDeliveryDriver {
  private readonly options: LearningSqliteDriverOptions;

  public constructor(options: LearningSqliteDriverOptions) {
    if (!options.mockOutbound && options.databaseSession === undefined) {
      throw new Error('Learning SQLite Driver requires a Database Session');
    }
    this.options = options;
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

    if (this.options.mockOutbound === true) {
      return {
        status: 'success',
        ...(prepared.operation === 'learning.createEmployee'
          ? { externalId: `mock-${request.idempotencyKey}` }
          : {}),
        transportMetadata: {
          transport: 'sqlite',
          mock: true,
        },
      };
    }

    if (this.options.databaseSession === undefined) {
      throw new Error('Learning SQLite Driver requires a Database Session');
    }
    try {
      return await this.options.databaseSession.transaction(
        (database) =>
          prepared.operation === 'learning.createEmployee'
          ? this.createEmployeeWithSession(database, prepared.payload)
          : prepared.operation === 'learning.updateEmployee'
            ? this.updateEmployeeWithSession(
                database,
                request.targetId ?? '',
                prepared.payload,
              )
            : this.deactivateEmployeeWithSession(
                database,
                request.targetId ?? '',
              ),
      );
    } catch (error) {
      return learningDatabaseSessionFailure(error);
    }
  }

  private async createEmployeeWithSession(
    database: DatabaseAdapterTransaction,
    payload: z.infer<typeof createEmployeeSchema>,
  ): Promise<DeliveryOutcome> {
    const schemaFailure = await validateEmployeeSchemaWithSession(database);
    if (schemaFailure !== undefined) return schemaFailure;
    const result = await database.execute(`
      INSERT INTO employees (
        employeeId,
        firstName,
        lastName,
        email,
        department,
        startDate,
        managerId
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      payload.employeeId ?? null,
      payload.firstName,
      payload.lastName,
      payload.email,
      payload.department ?? null,
      payload.startDate ?? null,
      payload.managerId ?? null,
    ]);
    const identity = await database.execute<{ id: number | string }>(
      'SELECT last_insert_rowid() AS id',
    );
    return {
      status: 'success',
      externalId: String(identity.rows[0]?.id),
      transportMetadata: {
        transport: 'sqlite',
        changes: result.affectedRows,
      },
    };
  }

  private async updateEmployeeWithSession(
    database: DatabaseAdapterTransaction,
    targetId: string,
    payload: z.infer<typeof updateEmployeeSchema>,
  ): Promise<DeliveryOutcome> {
    const schemaFailure = await validateEmployeeSchemaWithSession(database);
    if (schemaFailure !== undefined) return schemaFailure;
    const entries = Object.entries(payload)
      .filter((entry) => entry[1] !== undefined);
    const result = await database.execute(
      `UPDATE employees SET ${
        entries.map(([column]) => `${column} = ?`).join(', ')
      } WHERE id = ?`,
      [
        ...entries.map(([, value]) => value),
        targetId,
      ],
    );
    if (result.affectedRows === 0) {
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
        changes: result.affectedRows,
      },
    };
  }

  private async deactivateEmployeeWithSession(
    database: DatabaseAdapterTransaction,
    targetId: string,
  ): Promise<DeliveryOutcome> {
    const schemaFailure = await validateEmployeeSchemaWithSession(
      database,
      true,
    );
    if (schemaFailure !== undefined) return schemaFailure;
    const result = await database.execute(
      'UPDATE employees SET active = 0 WHERE id = ?',
      [targetId],
    );
    return {
      status: 'success',
      transportMetadata: {
        transport: 'sqlite',
        changes: result.affectedRows,
      },
    };
  }

}

function learningDatabaseSessionFailure(error: unknown): DeliveryOutcome {
  const failure = error instanceof DatabaseAdapterError
    ? error
    : {
        kind: 'operation' as const,
        retryable: true,
        ambiguous: true,
        detail: error instanceof Error ? error.message : String(error),
      };
  return {
    status: failure.kind === 'constraint' || failure.kind === 'schema'
      ? 'terminal_failure'
      : failure.retryable
        ? 'retryable_failure'
        : 'terminal_failure',
    message: failure.kind === 'open'
      ? `Could not open Learning SQLite database: ${failure.detail}`
      : failure.kind === 'schema' || failure.kind === 'constraint'
        ? `Learning SQLite rejected the Action: ${failure.detail}`
        : `Learning SQLite delivery failed: ${failure.detail}`,
    ...(
      failure.retryable
        ? { ambiguous: failure.ambiguous }
        : {}
    ),
  };
}

async function validateEmployeeSchemaWithSession(
  database: DatabaseAdapterTransaction,
  requiresActive = false,
): Promise<DeliveryOutcome | undefined> {
  const result = await database.execute<{ name: string }>(`
    SELECT name
    FROM pragma_table_info('employees')
  `);
  return validateEmployeeColumns(
    result.rows.map(({ name }) => name),
    requiresActive,
  );
}

function validateEmployeeColumns(
  columns: readonly string[],
  requiresActive: boolean,
): DeliveryOutcome | undefined {
  if (columns.length === 0) {
    return {
      status: 'terminal_failure',
      message: 'Learning SQLite schema is invalid: no such table: employees',
    };
  }

  const presentColumns = new Set(columns);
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
