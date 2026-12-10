// SPDX-License-Identifier: Apache-2.0
import type { ActionOperation } from './action-operation.js';
import { z } from 'zod';

export type DatabaseConnectionType =
  | 'sqlite'
  | 'mysql'
  | 'mariadb'
  | 'postgres';
export type ActionDeliveryConnectionType = DatabaseConnectionType | 'api';

export interface SqliteSystemConnection {
  type: 'sqlite';
  connectionString: string;
}

export interface DatabaseTlsConfiguration {
  enabled: boolean;
  rejectUnauthorized: boolean;
  caFile?: string;
  certFile?: string;
  keyFile?: string;
  serverName?: string;
}

export interface DatabasePoolConfiguration {
  maxConnections: number;
  acquisitionTimeoutMs: number;
  idleTimeoutMs: number;
}

interface RemoteDatabaseSystemConnection {
  connectionString: string;
  tls: DatabaseTlsConfiguration;
  pool: DatabasePoolConfiguration;
}

export interface MysqlSystemConnection extends RemoteDatabaseSystemConnection {
  type: 'mysql';
}

export interface MariaDbSystemConnection
  extends RemoteDatabaseSystemConnection {
  type: 'mariadb';
}

export interface PostgresSystemConnection
  extends RemoteDatabaseSystemConnection {
  type: 'postgres';
}

export type DatabaseSystemConnection =
  | SqliteSystemConnection
  | MysqlSystemConnection
  | MariaDbSystemConnection
  | PostgresSystemConnection;

export interface ApiSystemConnection {
  type: 'api';
  apiUrl: string;
  apiToken: string;
}

export type SystemConnection = DatabaseSystemConnection | ApiSystemConnection;
export type SystemConnections = Readonly<Record<string, SystemConnection>>;
export type SystemConnectionAvailability = Readonly<Record<
  string,
  | { status: 'connected' }
  | { status: 'unavailable'; error: string }
>>;

export interface DatabaseAdapterTransaction {
  execute<Row extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    parameters?: readonly unknown[],
  ): Promise<{ rows: Row[]; affectedRows: number }>;
}

export interface DatabaseAdapterSession
  extends DatabaseAdapterTransaction {
  readonly dialect: DatabaseConnectionType;
  transaction<Result>(
    operation: (transaction: DatabaseAdapterTransaction) => Promise<Result>,
  ): Promise<Result>;
  readonlyTransaction?<Result>(
    operation: (transaction: DatabaseAdapterTransaction) => Promise<Result>,
  ): Promise<Result>;
  health(): Promise<{
    dialect: DatabaseConnectionType;
    healthy: true;
  }>;
  close(): Promise<void>;
}

export type DatabaseAdapterSessionFactory = (
  connection: DatabaseSystemConnection,
) => Promise<DatabaseAdapterSession>;

export interface SystemConnectionRuntimeContext {
  databaseSessions: Readonly<Record<string, DatabaseAdapterSession>>;
}

const sqliteConnectionSchema = z.object({
  type: z.literal('sqlite'),
  connectionString: z.string().trim().min(1),
}).strict();

const tlsFilePathSchema = z.string()
  .trim()
  .min(1)
  .refine(
    (value) =>
      !value.includes('-----BEGIN')
      && !/[\0\r\n]/u.test(value),
    'TLS material must reference a file path, not embedded secret content',
  );

const tlsServerNameSchema = z.string()
  .trim()
  .min(1)
  .refine((value) => {
    try {
      const parsed = new URL(`https://${value}`);
      return parsed.hostname === value
        && parsed.username.length === 0
        && parsed.password.length === 0
        && parsed.port.length === 0;
    } catch {
      return false;
    }
  }, 'TLS serverName must be a hostname without a port or credentials');

const databaseTlsSchema = z.object({
  enabled: z.boolean().default(false),
  rejectUnauthorized: z.boolean().default(true),
  caFile: tlsFilePathSchema.optional(),
  certFile: tlsFilePathSchema.optional(),
  keyFile: tlsFilePathSchema.optional(),
  serverName: tlsServerNameSchema.optional(),
}).strict().prefault({});

const databasePoolSchema = z.object({
  maxConnections: z.number().int().positive().default(5),
  acquisitionTimeoutMs: z.number().int().positive().default(5000),
  idleTimeoutMs: z.number().int().positive().default(30000),
}).strict().prefault({});

const remoteConnectionTypeSchema = z.enum([
  'mysql',
  'mariadb',
  'postgres',
  'postgresql',
]).transform((type) => type === 'postgresql' ? 'postgres' : type);

const remoteDatabaseConnectionSchema = z.object({
  type: remoteConnectionTypeSchema,
  connectionString: z.string().trim().min(1),
  tls: databaseTlsSchema,
  pool: databasePoolSchema,
}).strict().superRefine((connection, context) => {
  validateTlsConfiguration(connection.tls, context);
  validateRemoteConnectionString(connection, context);
});

export const databaseSystemConnectionSchema = z.union([
  sqliteConnectionSchema,
  remoteDatabaseConnectionSchema,
]);

const apiSystemConnectionSchema = z.object({
  type: z.literal('api'),
  apiUrl: z.url(),
  apiToken: z.string().min(1),
}).strict();

export const systemConnectionSchema = z.union([
  apiSystemConnectionSchema,
  databaseSystemConnectionSchema,
]);

export const systemConnectionsSchema = z.record(
  z.string(),
  systemConnectionSchema,
);

export const systemConnectionAvailabilitySchema = z.record(
  z.string(),
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('connected') }).strict(),
    z.object({
      status: z.literal('unavailable'),
      error: z.string().min(1),
    }).strict(),
  ]),
);

export interface DeliveryRequest {
  targetSystem: string;
  operation: ActionOperation;
  targetId?: string;
  payload: unknown;
  idempotencyKey: string;
}

export interface DeliverySuccess {
  status: 'success';
  externalId?: string;
  transportMetadata?: Readonly<Record<string, unknown>>;
}

export interface DeliveryFailure {
  status: 'retryable_failure' | 'terminal_failure';
  message: string;
  ambiguous?: boolean;
  retryHint?: Readonly<{ retryAfterMs: number }>;
  transportMetadata?: Readonly<Record<string, unknown>>;
}

export type DeliveryOutcome = DeliverySuccess | DeliveryFailure;

export interface ActionDeliveryDriver {
  deliver(request: DeliveryRequest): Promise<DeliveryOutcome>;
}

export interface ActionDeliveryDriverFactoryContext {
  connection: SystemConnection;
  mockOutbound: boolean;
  databaseSession?: DatabaseAdapterSession;
}

export type ActionDeliveryDriverFactory = (
  context: ActionDeliveryDriverFactoryContext,
) => ActionDeliveryDriver;

export interface ActionDeliveryDriverContribution {
  name: string;
  system: string;
  connectionType: ActionDeliveryConnectionType;
  requiredRuntimeConfiguration: readonly string[];
  factory: ActionDeliveryDriverFactory;
}

export class ActionDeliveryDriverRegistry {
  private readonly drivers = new Map<string, ActionDeliveryDriver>();

  public register(
    system: string,
    connectionType: ActionDeliveryConnectionType,
    driver: ActionDeliveryDriver,
  ): this {
    this.drivers.set(driverKey(system, connectionType), driver);
    return this;
  }

  public resolve(
    system: string,
    connectionType: ActionDeliveryConnectionType,
  ): ActionDeliveryDriver {
    const driver = this.drivers.get(driverKey(system, connectionType));
    if (!driver) {
      throw new Error(
        `No Action Delivery Driver registered for ${system}/${connectionType}`,
      );
    }
    return driver;
  }

  public has(
    system: string,
    connectionType: ActionDeliveryConnectionType,
  ): boolean {
    return this.drivers.has(driverKey(system, connectionType));
  }
}

export function createActionDeliveryDriverRegistry(
  contributions: readonly ActionDeliveryDriverContribution[],
  systemConnections: SystemConnections,
  mockOutbound = false,
  databaseSessions: Readonly<Record<string, DatabaseAdapterSession>> = {},
): ActionDeliveryDriverRegistry {
  const registry = new ActionDeliveryDriverRegistry();
  const missingConfigurationFailures = new Map<string, {
    system: string;
    connectionType: ActionDeliveryConnectionType;
    driverName: string;
    fields: string[];
  }>();
  for (const contribution of contributions) {
    const connection = systemConnections[contribution.system];
    if (
      connection === undefined ||
      connection.type !== contribution.connectionType
    ) {
      continue;
    }
    const missingConfiguration = contribution.requiredRuntimeConfiguration
      .filter((field) => {
        const value = (connection as unknown as Record<string, unknown>)[field];
        return typeof value !== 'string' || value.length === 0;
      });
    if (missingConfiguration.length > 0) {
        const key = driverKey(
          contribution.system,
          contribution.connectionType,
        );
        missingConfigurationFailures.set(key, {
          system: contribution.system,
          connectionType: contribution.connectionType,
          driverName: contribution.name,
          fields: missingConfiguration,
        });
        continue;
    }
    const databaseSession = connection.type === 'api'
      ? undefined
      : databaseSessions[contribution.system];
    if (
      !mockOutbound
      && connection.type !== 'api'
      && databaseSession === undefined
    ) {
      continue;
    }
    const driver = contribution.factory({
      connection,
      mockOutbound,
      ...(databaseSession === undefined ? {} : { databaseSession }),
    });
    if (typeof driver.deliver !== 'function') {
      throw new Error(
        `Driver ${contribution.name} factory must return an Action Delivery Driver`,
      );
    }
    registry.register(
      contribution.system,
      contribution.connectionType,
      driver,
    );
  }
  for (const [
    ,
    { system, connectionType, driverName, fields },
  ] of missingConfigurationFailures) {
    if (!registry.has(system, connectionType)) {
      throw new Error(
        `Driver ${driverName} requires runtime configuration: ${fields.join(', ')}`,
      );
    }
  }
  return registry;
}

function driverKey(
  system: string,
  connectionType: ActionDeliveryConnectionType,
): string {
  return `${system}/${connectionType}`;
}

function validateTlsConfiguration(
  tls: DatabaseTlsConfiguration,
  context: z.RefinementCtx,
): void {
  const certificateFields = [
    tls.caFile,
    tls.certFile,
    tls.keyFile,
    tls.serverName,
  ];
  if (!tls.enabled && certificateFields.some((value) => value !== undefined)) {
    context.addIssue({
      code: 'custom',
      message: 'TLS certificate and server options require tls.enabled',
      path: ['tls'],
    });
  }
  if ((tls.certFile === undefined) !== (tls.keyFile === undefined)) {
    context.addIssue({
      code: 'custom',
      message: 'TLS client certificate and key files must be configured together',
      path: ['tls'],
    });
  }
}

function validateRemoteConnectionString(
  connection: RemoteDatabaseConnectionInput,
  context: z.RefinementCtx,
): void {
  let parsed: URL;
  try {
    parsed = new URL(connection.connectionString);
  } catch {
    context.addIssue({
      code: 'custom',
      message: 'Database connectionString must be a complete URL',
      path: ['connectionString'],
    });
    return;
  }

  const expectedSchemes = {
    mysql: ['mysql:'],
    mariadb: ['mariadb:'],
    postgres: ['postgres:', 'postgresql:'],
  } as const;
  if (
    !expectedSchemes[connection.type].includes(
      parsed.protocol as never,
    )
    || parsed.hostname.length === 0
    || parsed.pathname.length <= 1
    || parsed.username.length === 0
    || parsed.password.length === 0
  ) {
    context.addIssue({
      code: 'custom',
      message:
        'Database connectionString must match the selected Connection Type and include complete connection details',
      path: ['connectionString'],
    });
  }

  validateConnectionStringTlsPolicy(parsed, connection.tls, context);
}

interface RemoteDatabaseConnectionInput {
  type: 'mysql' | 'mariadb' | 'postgres';
  connectionString: string;
  tls: DatabaseTlsConfiguration;
}

const tlsEnabledParameters = [
  'ssl',
  'tls',
  'sslmode',
  'ssl-mode',
] as const;
const tlsVerificationParameters = [
  'rejectunauthorized',
  'sslrejectunauthorized',
  'verify-server-certificate',
  'sslmode',
  'ssl-mode',
] as const;
const tlsFileParameters = {
  caFile: ['ca', 'sslca', 'ssl-ca', 'sslrootcert'],
  certFile: ['cert', 'sslcert', 'ssl-cert'],
  keyFile: ['key', 'sslkey', 'ssl-key'],
} as const;
const tlsEnabledParameterSet = new Set<string>(tlsEnabledParameters);
const tlsVerificationParameterSet = new Set<string>(
  tlsVerificationParameters,
);
const tlsFileParameterFields = new Map(
  Object.entries(tlsFileParameters)
    .flatMap(([field, keys]) =>
      keys.map((key) => [key, field] as const)),
);

const tlsEnabledValues = new Map<string, boolean>([
  ['true', true],
  ['1', true],
  ['require', true],
  ['required', true],
  ['preferred', true],
  ['verify-ca', true],
  ['verify-full', true],
  ['verify_ca', true],
  ['verify_identity', true],
  ['false', false],
  ['0', false],
  ['disable', false],
  ['disabled', false],
]);

const tlsVerificationValues = new Map<string, boolean>([
  ['true', true],
  ['1', true],
  ['verify-full', true],
  ['verify-ca', true],
  ['verify_ca', true],
  ['verify_identity', true],
  ['false', false],
  ['0', false],
  ['require', false],
  ['required', false],
  ['preferred', false],
]);

function validateConnectionStringTlsPolicy(
  parsed: URL,
  tls: DatabaseTlsConfiguration,
  context: z.RefinementCtx,
): void {
  let conflicts = false;
  for (const [rawKey, value] of parsed.searchParams.entries()) {
    const key = rawKey.toLowerCase();
    const normalizedValue = value.toLowerCase();
    if (tlsEnabledParameterSet.has(key)) {
      const enabled = tlsEnabledValues.get(normalizedValue);
      if (enabled === undefined || enabled !== tls.enabled) {
        conflicts = true;
      }
    }
    if (tlsVerificationParameterSet.has(key)) {
      const verified = tlsVerificationValues.get(normalizedValue);
      const disabledMode =
        (key === 'sslmode' || key === 'ssl-mode')
        && tlsEnabledValues.get(normalizedValue) === false;
      if (
        disabledMode
          ? false
          : verified === undefined || verified !== tls.rejectUnauthorized
      ) {
        conflicts = true;
      }
    }
    const fileField = tlsFileParameterFields.get(key);
    if (
      fileField !== undefined
      && value !== tls[fileField as keyof DatabaseTlsConfiguration]
    ) {
      conflicts = true;
    }
  }

  if (conflicts) {
    context.addIssue({
      code: 'custom',
      message:
        'TLS URL parameters must not conflict with structured TLS policy',
      path: ['connectionString'],
    });
  }
}
