// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { z } from 'zod';
import type {
  ApiSystemConnection,
  DatabaseSystemConnection,
  SqliteSystemConnection,
  SystemConnection,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';
import {
  systemConnectionsSchema,
} from '@niceandjunky/bridgekit-engine';
import {
  validateRegistry,
  type SystemRegistryEntry,
} from './systems/registry.js';

function positiveIntegerEnvironmentValue(
  defaultValue: string,
  variableName: string,
  options: {
    maximum?: number;
    invalidMessage?: string;
  } = {},
) {
  return z.string()
    .default(defaultValue)
    .transform((value) => {
      const parsed = Number(value);
      const exceedsMaximum = options.maximum !== undefined
        && parsed > options.maximum;
      if (!Number.isInteger(parsed) || parsed <= 0 || exceedsMaximum) {
        throw new Error(
          options.invalidMessage
            ?? `${variableName} must be a positive integer`,
        );
      }
      return parsed;
    });
}

export const envSchema = z
  .object({
    HMAC_VERIFY: z
      .enum(['true', 'false'])
      .default('true'),
    HR_WEBHOOK_SECRET: z
      .string()
      .optional(),
    PORT: positiveIntegerEnvironmentValue('3000', 'PORT', {
      maximum: 65535,
      invalidMessage:
        'PORT must be a positive integer between 1 and 65535',
    }),
    NODE_ENV: z
      .enum(['development', 'production', 'test'])
      .default('development'),
    MOCK_OUTBOUND: z
      .enum(['true', 'false'])
      .default('true'),
    APP_CONNECTION_TYPE: z.enum([
      'sqlite',
      'mysql',
      'mariadb',
      'postgres',
      'postgresql',
    ]).optional(),
    APP_CONNECTION_STRING: z
      .string()
      .trim()
      .min(1)
      .optional(),
    LEARNING_API_URL: z
      .string()
      .optional(),
    LEARNING_API_TOKEN: z
      .string()
      .optional(),
    PROCESSING_INTERVAL_SECONDS: positiveIntegerEnvironmentValue(
      '10',
      'PROCESSING_INTERVAL_SECONDS',
    ),
    TRIGGER_PROCESSING_MAX_ATTEMPTS: positiveIntegerEnvironmentValue(
      '3',
      'TRIGGER_PROCESSING_MAX_ATTEMPTS',
    ),
    ACTION_DELIVERY_MAX_ATTEMPTS: positiveIntegerEnvironmentValue(
      '3',
      'ACTION_DELIVERY_MAX_ATTEMPTS',
    ),
    STUCK_THRESHOLD_SECONDS: positiveIntegerEnvironmentValue(
      '300',
      'STUCK_THRESHOLD_SECONDS',
    ),
    CLEANUP_INTERVAL_SECONDS: positiveIntegerEnvironmentValue(
      '3600',
      'CLEANUP_INTERVAL_SECONDS',
    ),
    RETENTION_DAYS: positiveIntegerEnvironmentValue(
      '30',
      'RETENTION_DAYS',
      {
        invalidMessage:
          'RETENTION_DAYS must be a positive integer (use a large value like 36500 for ~100 years if retention is not desired)',
      },
    )
      .describe('Number of days to retain authoritative APP records.'),
    SYNC_LOG_RETENTION_DAYS: positiveIntegerEnvironmentValue(
      '30',
      'SYNC_LOG_RETENTION_DAYS',
    )
      .describe('Number of days to retain Poll & Sync records.'),
  })
  .superRefine((data, ctx) => {
    // If HMAC_VERIFY is true, HR_WEBHOOK_SECRET is required
    if (data.HMAC_VERIFY === 'true' && !data.HR_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'HR_WEBHOOK_SECRET is required when HMAC_VERIFY is true',
        path: ['HR_WEBHOOK_SECRET'],
      });
    }

  });

type ParsedEnvironment = z.infer<typeof envSchema>;

export type SqliteSystemConfig = SqliteSystemConnection;
export type ApiSystemConfig = ApiSystemConnection;
export type DatabaseSystemConfig = DatabaseSystemConnection;
export type SystemConfig = SystemConnection;
export type SystemConfigs = SystemConnections;

function resolveSqlitePath(connectionString: string): string {
  return connectionString === ':memory:'
    ? connectionString
    : path.resolve(process.cwd(), connectionString);
}

export function validateAppDatabaseConnection(
  environment: Readonly<Record<string, string | undefined>>,
): DatabaseSystemConfig {
  return validateDatabaseConnection(environment, 'app', 'APP');
}

export function validateAppSqliteConnection(
  environment: Readonly<Record<string, string | undefined>>,
): SqliteSystemConfig {
  const connection = validateAppDatabaseConnection(environment);
  if (connection.type !== 'sqlite') {
    throw new Error(
      'APP_CONNECTION_TYPE must be sqlite for SQLite-only operator commands',
    );
  }
  return connection;
}

function requireEmptyBranchVariable(
  environment: Readonly<Record<string, string | undefined>>,
  variable: string,
  type: string,
  system: string,
): void {
  const value = environment[variable];
  if (value !== undefined && value.trim() !== '') {
    throw new Error(
      `${variable} must be empty for ${type} system ${system}`,
    );
  }
}

export function validateSystemConfigs(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  registry?: Readonly<Record<string, SystemRegistryEntry>>,
): SystemConfigs {
  if (registry === undefined) {
    throw new Error('A System registry is required');
  }
  validateRegistry(registry);
  const systems: Record<string, SystemConfig> = {};

  for (const [name, system] of Object.entries(registry)) {
    if (!system.enabled) continue;

    if (name === 'app') {
      systems[name] = validateAppDatabaseConnection(environment);
      continue;
    }

    const prefix = name.toUpperCase();
    const typeVar = `${prefix}_CONNECTION_TYPE`;
    const configuredType = environment[typeVar]?.trim().toLowerCase();

    if (!configuredType) {
      continue;
    }
    if (
      name === 'hr'
      && configuredType !== 'sqlite'
      && configuredType !== 'api'
    ) {
      throw new Error(
        `${typeVar} must be one of sqlite or api`,
      );
    }
    if (
      configuredType !== 'sqlite'
      && configuredType !== 'mysql'
      && configuredType !== 'mariadb'
      && configuredType !== 'postgres'
      && configuredType !== 'postgresql'
      && configuredType !== 'api'
    ) {
      throw new Error(
        `${typeVar} must be one of sqlite, mysql, mariadb, postgres, postgresql, or api`,
      );
    }
    if (configuredType !== 'api') {
      requireEmptyBranchVariable(
        environment,
        `${prefix}_API_URL`,
        configuredType,
        name,
      );
      requireEmptyBranchVariable(
        environment,
        `${prefix}_API_TOKEN`,
        configuredType,
        name,
      );
      systems[name] = validateDatabaseConnection(
        environment,
        name,
        prefix,
      );
      continue;
    }

    const urlVar = `${prefix}_API_URL`;
    const tokenVar = `${prefix}_API_TOKEN`;
    requireEmptyBranchVariable(
      environment,
      `${prefix}_CONNECTION_STRING`,
      configuredType,
      name,
    );
    for (const variable of databasePolicyVariables(prefix)) {
      requireEmptyBranchVariable(
        environment,
        variable,
        configuredType,
        name,
      );
    }
    const apiResult = z.object({
      apiUrl: z.string()
        .trim()
        .min(1, `${urlVar} is required for api system ${name}`)
        .transform((value, context) => {
          const normalized = value.replace(/\/+$/, '');
          try {
            const parsed = new URL(normalized);
            if (
              !/^https?:\/\/[^/]+/iu.test(normalized)
              ||
              !['http:', 'https:'].includes(parsed.protocol)
              || parsed.hostname.length === 0
              || parsed.username.length > 0
              || parsed.password.length > 0
            ) {
              throw new Error('invalid API URL');
            }
            return `${parsed.origin}` +
              `${parsed.pathname.replace(/\/+$/, '')}` +
              `${parsed.search}${parsed.hash}`;
          } catch {
            context.issues.push({
              code: z.ZodIssueCode.custom,
              message: `${urlVar} must be a valid HTTP(S) URL with a hostname`,
              input: value,
            });
            return z.NEVER;
          }
        }),
      apiToken: z.string()
        .trim()
        .min(1, `${tokenVar} is required for api system ${name}`),
    }).safeParse({
      apiUrl: environment[urlVar],
      apiToken: environment[tokenVar],
    });
    if (!apiResult.success) {
      const missingUrl = !environment[urlVar]?.trim();
      const message = missingUrl
        ? `${urlVar} is required for api system ${name}`
        : apiResult.error.issues[0]?.path[0] === 'apiToken'
          ? `${tokenVar} is required for api system ${name}`
          : `${urlVar} must be a valid HTTP(S) URL with a hostname`;
      throw new Error(message);
    }
    systems[name] = {
      type: 'api',
      apiUrl: apiResult.data.apiUrl,
      apiToken: apiResult.data.apiToken,
    };
  }

  return systems;
}

function validateDatabaseConnection(
  environment: Readonly<Record<string, string | undefined>>,
  system: string,
  prefix: string,
): DatabaseSystemConfig {
  const typeVariable = `${prefix}_CONNECTION_TYPE`;
  const connectionVariable = `${prefix}_CONNECTION_STRING`;
  const configuredType = environment[typeVariable]?.trim().toLowerCase();
  if (!configuredType) {
    throw new Error(`${typeVariable} is required`);
  }
  if (
    configuredType !== 'sqlite'
    && configuredType !== 'mysql'
    && configuredType !== 'mariadb'
    && configuredType !== 'postgres'
    && configuredType !== 'postgresql'
  ) {
    throw new Error(
      `${typeVariable} must select a database; APP and external api connections use separate configuration`,
    );
  }
  const connectionString = environment[connectionVariable]?.trim();
  if (!connectionString) {
    throw new Error(
      `${connectionVariable} is required for ${configuredType} system ${system}`,
    );
  }
  requireEmptyBranchVariable(
    environment,
    `${prefix}_API_URL`,
    configuredType,
    system,
  );
  requireEmptyBranchVariable(
    environment,
    `${prefix}_API_TOKEN`,
    configuredType,
    system,
  );

  if (configuredType === 'sqlite') {
    for (const variable of databasePolicyVariables(prefix)) {
      requireEmptyBranchVariable(
        environment,
        variable,
        configuredType,
        system,
      );
    }
    return {
      type: 'sqlite',
      connectionString: resolveSqlitePath(connectionString),
    };
  }

  const parsed = systemConnectionsSchema.safeParse({
    database: {
      type: configuredType,
      connectionString,
      tls: readTlsEnvironment(environment, prefix),
      pool: readPoolEnvironment(environment, prefix),
    },
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      issue === undefined
        ? `Invalid ${prefix} database connection`
        : issue.message,
    );
  }
  const connection = parsed.data.database;
  if (connection === undefined || connection.type === 'api') {
    throw new Error(`${typeVariable} must select a database`);
  }
  if (connection.type === 'sqlite') {
    throw new Error(`${typeVariable} must select a remote database`);
  }
  return connection;
}

function readTlsEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  prefix: string,
) {
  return {
    enabled: readOptionalBoolean(
      environment,
      `${prefix}_TLS_ENABLED`,
    ),
    rejectUnauthorized: readOptionalBoolean(
      environment,
      `${prefix}_TLS_REJECT_UNAUTHORIZED`,
    ),
    caFile: readOptionalString(
      environment,
      `${prefix}_TLS_CA_FILE`,
    ),
    certFile: readOptionalString(
      environment,
      `${prefix}_TLS_CERT_FILE`,
    ),
    keyFile: readOptionalString(
      environment,
      `${prefix}_TLS_KEY_FILE`,
    ),
    serverName: readOptionalString(
      environment,
      `${prefix}_TLS_SERVER_NAME`,
    ),
  };
}

function readPoolEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
  prefix: string,
) {
  return {
    maxConnections: readOptionalPositiveInteger(
      environment,
      `${prefix}_POOL_MAX_CONNECTIONS`,
    ),
    acquisitionTimeoutMs: readOptionalPositiveInteger(
      environment,
      `${prefix}_POOL_ACQUISITION_TIMEOUT_MS`,
    ),
    idleTimeoutMs: readOptionalPositiveInteger(
      environment,
      `${prefix}_POOL_IDLE_TIMEOUT_MS`,
    ),
  };
}

function readOptionalBoolean(
  environment: Readonly<Record<string, string | undefined>>,
  variable: string,
): boolean | undefined {
  const value = environment[variable];
  if (value === undefined || value.trim() === '') return undefined;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw new Error(`${variable} must be true or false`);
}

function readOptionalPositiveInteger(
  environment: Readonly<Record<string, string | undefined>>,
  variable: string,
): number | undefined {
  const value = environment[variable];
  if (value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${variable} must be a positive integer`);
  }
  return parsed;
}

function readOptionalString(
  environment: Readonly<Record<string, string | undefined>>,
  variable: string,
): string | undefined {
  const value = environment[variable]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

function databasePolicyVariables(prefix: string): readonly string[] {
  return [
    `${prefix}_TLS_ENABLED`,
    `${prefix}_TLS_REJECT_UNAUTHORIZED`,
    `${prefix}_TLS_CA_FILE`,
    `${prefix}_TLS_CERT_FILE`,
    `${prefix}_TLS_KEY_FILE`,
    `${prefix}_TLS_SERVER_NAME`,
    `${prefix}_POOL_MAX_CONNECTIONS`,
    `${prefix}_POOL_ACQUISITION_TIMEOUT_MS`,
    `${prefix}_POOL_IDLE_TIMEOUT_MS`,
  ];
}

export function formatValidationError(error: unknown): string {
  if (error instanceof z.ZodError) {
    return error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ');
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

let parsedEnv: ParsedEnvironment;
try {
  parsedEnv = envSchema.parse(process.env);
} catch (error) {
  const message = formatValidationError(error);
  console.error(`[env] Configuration validation failed: ${message}`);
  process.exit(1);
}

const systemConfigs: SystemConfigs = {};

export const config: Readonly<{
  hmacVerify: ParsedEnvironment['HMAC_VERIFY'];
  hrWebhookSecret: ParsedEnvironment['HR_WEBHOOK_SECRET'];
  webhookSecrets: Record<string, string>;
  port: ParsedEnvironment['PORT'];
  nodeEnv: ParsedEnvironment['NODE_ENV'];
  mockOutbound: ParsedEnvironment['MOCK_OUTBOUND'];
  processingIntervalSeconds: ParsedEnvironment['PROCESSING_INTERVAL_SECONDS'];
  triggerProcessingMaxAttempts: ParsedEnvironment['TRIGGER_PROCESSING_MAX_ATTEMPTS'];
  actionDeliveryMaxAttempts: ParsedEnvironment['ACTION_DELIVERY_MAX_ATTEMPTS'];
  stuckThresholdSeconds: ParsedEnvironment['STUCK_THRESHOLD_SECONDS'];
  cleanupIntervalSeconds: ParsedEnvironment['CLEANUP_INTERVAL_SECONDS'];
  retentionDays: ParsedEnvironment['RETENTION_DAYS'];
  syncLogRetentionDays: ParsedEnvironment['SYNC_LOG_RETENTION_DAYS'];
  systemConfigs: SystemConfigs;
}> = {
  hmacVerify: parsedEnv.HMAC_VERIFY,
  hrWebhookSecret: parsedEnv.HR_WEBHOOK_SECRET,
  webhookSecrets: {
    hr: parsedEnv.HR_WEBHOOK_SECRET || '',
  },
  port: parsedEnv.PORT,
  nodeEnv: parsedEnv.NODE_ENV,
  mockOutbound: parsedEnv.MOCK_OUTBOUND,
  processingIntervalSeconds: parsedEnv.PROCESSING_INTERVAL_SECONDS,
  triggerProcessingMaxAttempts: parsedEnv.TRIGGER_PROCESSING_MAX_ATTEMPTS,
  actionDeliveryMaxAttempts: parsedEnv.ACTION_DELIVERY_MAX_ATTEMPTS,
  stuckThresholdSeconds: parsedEnv.STUCK_THRESHOLD_SECONDS,
  cleanupIntervalSeconds: parsedEnv.CLEANUP_INTERVAL_SECONDS,
  retentionDays: parsedEnv.RETENTION_DAYS,
  syncLogRetentionDays: parsedEnv.SYNC_LOG_RETENTION_DAYS,
  systemConfigs,
};
