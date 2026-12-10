// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  DatabaseAdapterError,
} from '@niceandjunky/bridgekit-baseline';
import type {
  ActionDeliveryDriver,
  DatabaseConnectionType,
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

export interface LearningDatabaseDriverOptions {
  connectionType?: DatabaseConnectionType;
  databaseSession?: DatabaseAdapterSession;
  mockOutbound?: boolean;
}

export class LearningDatabaseDriver implements ActionDeliveryDriver {
  private readonly options: LearningDatabaseDriverOptions;
  private readonly dialect: DatabaseConnectionType;

  public constructor(options: LearningDatabaseDriverOptions) {
    if (!options.mockOutbound && options.databaseSession === undefined) {
      throw new Error('Learning Database Driver requires a Database Session');
    }
    this.dialect = options.databaseSession?.dialect
      ?? options.connectionType
      ?? 'sqlite';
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
          transport: this.dialect,
          mock: true,
        },
      };
    }

    if (this.options.databaseSession === undefined) {
      throw new Error('Learning Database Driver requires a Database Session');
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
      return learningDatabaseSessionFailure(error, this.dialect);
    }
  }

  private async createEmployeeWithSession(
    database: DatabaseAdapterTransaction,
    payload: z.infer<typeof createEmployeeSchema>,
  ): Promise<DeliveryOutcome> {
    const schemaFailure = await this.validateEmployeeSchema(database);
    if (schemaFailure !== undefined) return schemaFailure;
    const parameters = [
      payload.employeeId ?? null,
      payload.firstName,
      payload.lastName,
      payload.email,
      payload.department ?? null,
      payload.startDate ?? null,
      payload.managerId ?? null,
    ];
    const columns = [
      'employeeId',
      'firstName',
      'lastName',
      'email',
      'department',
      'startDate',
      'managerId',
    ].map((column) => this.quoteIdentifier(column));
    const returning = this.dialect === 'postgres'
      ? ` RETURNING ${this.quoteIdentifier('id')}`
      : '';
    const result = await database.execute<{ id: number | string }>(
      `INSERT INTO ${this.quoteIdentifier('employees')} (${columns.join(', ')}) ` +
        `VALUES (${this.parameterPlaceholders(parameters.length)})${returning}`,
      parameters,
    );
    const identity = this.dialect === 'postgres'
      ? result
      : await database.execute<{ id: number | string }>(
          this.dialect === 'sqlite'
            ? 'SELECT last_insert_rowid() AS id'
            : 'SELECT LAST_INSERT_ID() AS id',
        );
    return {
      status: 'success',
      externalId: String(identity.rows[0]?.id),
      transportMetadata: {
        transport: this.dialect,
        changes: result.affectedRows,
      },
    };
  }

  private async updateEmployeeWithSession(
    database: DatabaseAdapterTransaction,
    targetId: string,
    payload: z.infer<typeof updateEmployeeSchema>,
  ): Promise<DeliveryOutcome> {
    const schemaFailure = await this.validateEmployeeSchema(database);
    if (schemaFailure !== undefined) return schemaFailure;
    const entries = Object.entries(payload)
      .filter((entry) => entry[1] !== undefined);
    const result = await database.execute(
      `UPDATE ${this.quoteIdentifier('employees')} SET ${
        entries.map(([column], index) =>
          `${this.quoteIdentifier(column)} = ${this.parameter(index + 1)}`)
          .join(', ')
      } WHERE ${this.quoteIdentifier('id')} = ${
        this.parameter(entries.length + 1)
      }`,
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
          transport: this.dialect,
          changes: 0,
        },
      };
    }
    return {
      status: 'success',
      transportMetadata: {
        transport: this.dialect,
        changes: result.affectedRows,
      },
    };
  }

  private async deactivateEmployeeWithSession(
    database: DatabaseAdapterTransaction,
    targetId: string,
  ): Promise<DeliveryOutcome> {
    const schemaFailure = await this.validateEmployeeSchema(
      database,
      true,
    );
    if (schemaFailure !== undefined) return schemaFailure;
    const result = await database.execute(
      `UPDATE ${this.quoteIdentifier('employees')} ` +
        `SET ${this.quoteIdentifier('active')} = ${this.parameter(1)} ` +
        `WHERE ${this.quoteIdentifier('id')} = ${this.parameter(2)}`,
      [
        0,
        targetId,
      ],
    );
    return {
      status: 'success',
      transportMetadata: {
        transport: this.dialect,
        changes: result.affectedRows,
      },
    };
  }

  private async validateEmployeeSchema(
    database: DatabaseAdapterTransaction,
    requiresActive = false,
  ): Promise<DeliveryOutcome | undefined> {
    const query = this.employeeColumnsQuery();
    const result = await database.execute<{ name: string }>(
      query.sql,
      query.parameters,
    );
    return validateEmployeeColumns(
      result.rows.map(({ name }) => name),
      requiresActive,
      this.dialect,
    );
  }

  private employeeColumnsQuery(): {
    sql: string;
    parameters: readonly unknown[];
  } {
    if (this.dialect === 'sqlite') {
      return {
        sql: "SELECT name FROM pragma_table_info('employees')",
        parameters: [],
      };
    }
    if (this.dialect === 'postgres') {
      return {
        sql: `
          SELECT column_name AS name
          FROM information_schema.columns
          WHERE table_schema = current_schema()
            AND table_name = $1
        `,
        parameters: ['employees'],
      };
    }
    return {
      sql: `
        SELECT COLUMN_NAME AS name
        FROM information_schema.columns
        WHERE table_schema = DATABASE()
          AND table_name = ?
      `,
      parameters: ['employees'],
    };
  }

  private quoteIdentifier(identifier: string): string {
    if (this.dialect === 'postgres') return `"${identifier}"`;
    if (this.dialect === 'mysql' || this.dialect === 'mariadb') {
      return `\`${identifier}\``;
    }
    return identifier;
  }

  private parameter(index: number): string {
    return this.dialect === 'postgres' ? `$${index}` : '?';
  }

  private parameterPlaceholders(count: number): string {
    return Array.from(
      { length: count },
      (_, index) => this.parameter(index + 1),
    ).join(', ');
  }
}

export {
  LearningDatabaseDriver as LearningSqliteDriver,
};
export type LearningSqliteDriverOptions = LearningDatabaseDriverOptions;

function learningDatabaseSessionFailure(
  error: unknown,
  dialect: DatabaseConnectionType,
): DeliveryOutcome {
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
      ? `Could not open Learning ${databaseLabel(dialect)} database: ${failure.detail}`
      : failure.kind === 'schema' || failure.kind === 'constraint'
        ? `Learning ${databaseLabel(dialect)} rejected the Action: ${failure.detail}`
        : `Learning ${databaseLabel(dialect)} delivery failed: ${failure.detail}`,
    ...(
      failure.retryable
        ? { ambiguous: failure.ambiguous }
        : {}
    ),
  };
}

function databaseLabel(dialect: DatabaseConnectionType): string {
  if (dialect === 'mysql') return 'MySQL';
  if (dialect === 'mariadb') return 'MariaDB';
  if (dialect === 'postgres') return 'PostgreSQL';
  return 'SQLite';
}

function validateEmployeeColumns(
  columns: readonly string[],
  requiresActive: boolean,
  dialect: DatabaseConnectionType,
): DeliveryOutcome | undefined {
  if (columns.length === 0) {
    return {
      status: 'terminal_failure',
      message: dialect === 'sqlite'
        ? 'Learning SQLite schema is invalid: no such table: employees'
        : 'Learning database schema is invalid: no such table: employees',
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
      message: dialect === 'sqlite'
        ? `Learning SQLite schema is invalid: no column named ${missingColumn}`
        : `Learning database schema is invalid: no column named ${missingColumn}`,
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
