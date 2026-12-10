// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { z } from 'zod';
import {
  systemConnectionsSchema,
  type DatabaseSystemConnection,
} from '@niceandjunky/bridgekit-engine';

function positiveInteger(defaultValue: number) {
  return z
    .string()
    .default(String(defaultValue))
    .transform((value) => {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error('must be a positive integer');
      }
      return parsed;
    });
}

export const envSchema = z.object({
  PORT: positiveInteger(3000),
  NODE_ENV: z
    .enum(['development', 'production', 'test'])
    .default('development'),
  APP_CONNECTION_TYPE: z.enum([
    'sqlite',
    'mysql',
    'mariadb',
    'postgres',
    'postgresql',
  ]),
  APP_CONNECTION_STRING: z.string().trim().min(1),
  APP_TLS_ENABLED: z.string().optional(),
  APP_TLS_REJECT_UNAUTHORIZED: z.string().optional(),
  APP_TLS_CA_FILE: z.string().optional(),
  APP_TLS_CERT_FILE: z.string().optional(),
  APP_TLS_KEY_FILE: z.string().optional(),
  APP_TLS_SERVER_NAME: z.string().optional(),
  APP_POOL_MAX_CONNECTIONS: z.string().optional(),
  APP_POOL_ACQUISITION_TIMEOUT_MS: z.string().optional(),
  APP_POOL_IDLE_TIMEOUT_MS: z.string().optional(),
  PROCESSING_INTERVAL_SECONDS: positiveInteger(10),
  TRIGGER_PROCESSING_MAX_ATTEMPTS: positiveInteger(3),
  ACTION_DELIVERY_MAX_ATTEMPTS: positiveInteger(3),
  STUCK_THRESHOLD_SECONDS: positiveInteger(300),
  CLEANUP_INTERVAL_SECONDS: positiveInteger(3600),
  RETENTION_DAYS: positiveInteger(30),
  SYNC_LOG_RETENTION_DAYS: positiveInteger(30),
  MOCK_OUTBOUND: z.enum(['true', 'false']).default('true'),
});

export type Environment = z.infer<typeof envSchema>;

export function validateAppDatabaseConnection(
  environment: Readonly<Record<string, string | undefined>>,
): DatabaseSystemConnection {
  const type = environment.APP_CONNECTION_TYPE?.trim();
  const connectionString = environment.APP_CONNECTION_STRING?.trim();
  if (!type) throw new Error('APP_CONNECTION_TYPE is required');
  if (
    type !== 'sqlite'
    && type !== 'mysql'
    && type !== 'mariadb'
    && type !== 'postgres'
    && type !== 'postgresql'
  ) {
    throw new Error(
      'APP_CONNECTION_TYPE must be sqlite, mysql, mariadb, postgres, or postgresql',
    );
  }
  if (!connectionString) {
    throw new Error(
      `APP_CONNECTION_STRING is required for ${type} APP Database`,
    );
  }
  if (type === 'sqlite') {
    for (const variable of databasePolicyVariables()) {
      if (environment[variable]?.trim()) {
        throw new Error(`${variable} must be empty for sqlite APP Database`);
      }
    }
    return {
      type,
      connectionString: connectionString === ':memory:'
        ? connectionString
        : path.resolve(process.cwd(), connectionString),
    };
  }

  const parsed = systemConnectionsSchema.safeParse({
    app: {
      type,
      connectionString,
      tls: {
        enabled: readBoolean(environment.APP_TLS_ENABLED, 'APP_TLS_ENABLED'),
        rejectUnauthorized: readBoolean(
          environment.APP_TLS_REJECT_UNAUTHORIZED,
          'APP_TLS_REJECT_UNAUTHORIZED',
        ),
        caFile: optionalString(environment.APP_TLS_CA_FILE),
        certFile: optionalString(environment.APP_TLS_CERT_FILE),
        keyFile: optionalString(environment.APP_TLS_KEY_FILE),
        serverName: optionalString(environment.APP_TLS_SERVER_NAME),
      },
      pool: {
        maxConnections: readPositiveInteger(
          environment.APP_POOL_MAX_CONNECTIONS,
          'APP_POOL_MAX_CONNECTIONS',
        ),
        acquisitionTimeoutMs: readPositiveInteger(
          environment.APP_POOL_ACQUISITION_TIMEOUT_MS,
          'APP_POOL_ACQUISITION_TIMEOUT_MS',
        ),
        idleTimeoutMs: readPositiveInteger(
          environment.APP_POOL_IDLE_TIMEOUT_MS,
          'APP_POOL_IDLE_TIMEOUT_MS',
        ),
      },
    },
  });
  if (!parsed.success) {
    throw new Error(
      parsed.error.issues[0]?.message ?? 'Invalid APP database connection',
    );
  }
  const connection = parsed.data.app;
  if (connection === undefined || connection.type === 'api') {
    throw new Error('APP_CONNECTION_TYPE must select a database');
  }
  return connection;
}

function databasePolicyVariables(): readonly string[] {
  return [
    'APP_TLS_ENABLED',
    'APP_TLS_REJECT_UNAUTHORIZED',
    'APP_TLS_CA_FILE',
    'APP_TLS_CERT_FILE',
    'APP_TLS_KEY_FILE',
    'APP_TLS_SERVER_NAME',
    'APP_POOL_MAX_CONNECTIONS',
    'APP_POOL_ACQUISITION_TIMEOUT_MS',
    'APP_POOL_IDLE_TIMEOUT_MS',
  ];
}

function readBoolean(
  value: string | undefined,
  variable: string,
): boolean | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${variable} must be true or false`);
}

function readPositiveInteger(
  value: string | undefined,
  variable: string,
): number | undefined {
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${variable} must be a positive integer`);
  }
  return parsed;
}

function optionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}
