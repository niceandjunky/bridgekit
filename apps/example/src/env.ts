// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { z } from 'zod';
import type {
  ApiSystemConnection,
  SqliteSystemConnection,
  SystemConnection,
  SystemConnections,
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
      .default('false'),
    APP_CONNECTION_TYPE: z
      .literal('sqlite')
      .optional(),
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

    if (data.APP_CONNECTION_TYPE && data.APP_CONNECTION_TYPE !== 'sqlite') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'APP_CONNECTION_TYPE must be sqlite; APP api connections are not supported',
        path: ['APP_CONNECTION_TYPE'],
      });
    }
  });

type ParsedEnvironment = z.infer<typeof envSchema>;

export type SqliteSystemConfig = SqliteSystemConnection;
export type ApiSystemConfig = ApiSystemConnection;
export type SystemConfig = SystemConnection;
export type SystemConfigs = SystemConnections;

function resolveSqlitePath(connectionString: string): string {
  return connectionString === ':memory:'
    ? connectionString
    : path.resolve(process.cwd(), connectionString);
}

const appSqliteConnectionEnvironmentSchema = z.object({
  APP_CONNECTION_TYPE: z.string().trim().optional(),
  APP_CONNECTION_STRING: z.string().trim().optional(),
  APP_API_URL: z.string().optional(),
  APP_API_TOKEN: z.string().optional(),
}).superRefine((environment, context) => {
  if (!environment.APP_CONNECTION_TYPE) {
    context.addIssue({
      code: 'custom',
      message: 'APP_CONNECTION_TYPE is required',
      path: ['APP_CONNECTION_TYPE'],
    });
  } else if (environment.APP_CONNECTION_TYPE !== 'sqlite') {
    context.addIssue({
      code: 'custom',
      message:
        'APP_CONNECTION_TYPE must be sqlite; ' +
          'APP api connections are not supported',
      path: ['APP_CONNECTION_TYPE'],
    });
  }
  if (!environment.APP_CONNECTION_STRING) {
    context.addIssue({
      code: 'custom',
      message:
        'APP_CONNECTION_STRING is required for sqlite system app',
      path: ['APP_CONNECTION_STRING'],
    });
  }
  for (const variable of ['APP_API_URL', 'APP_API_TOKEN'] as const) {
    const value = environment[variable];
    if (value !== undefined && value.trim() !== '') {
      context.addIssue({
        code: 'custom',
        message:
          `${variable} must be empty for the sqlite APP connection; ` +
            'remove it to disambiguate the connection',
        path: [variable],
      });
    }
  }
});

export function validateAppSqliteConnection(
  environment: Readonly<Record<string, string | undefined>>,
): SqliteSystemConfig {
  const parsed = appSqliteConnectionEnvironmentSchema.safeParse(environment);
  if (!parsed.success) {
    throw new Error(parsed.error.issues[0]?.message ?? 'Invalid APP connection');
  }
  const connectionString = parsed.data.APP_CONNECTION_STRING;
  if (connectionString === undefined) {
    throw new Error('APP_CONNECTION_STRING is required for sqlite system app');
  }
  return {
    type: 'sqlite',
    connectionString: resolveSqlitePath(connectionString),
  };
}

function requireEmptyBranchVariable(
  environment: Readonly<Record<string, string | undefined>>,
  variable: string,
  type: 'sqlite' | 'api',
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
      systems[name] = validateAppSqliteConnection(environment);
      continue;
    }

    const prefix = name.toUpperCase();
    const typeVar = `${prefix}_CONNECTION_TYPE`;
    const configuredType = environment[typeVar];

    if (!configuredType) {
      continue;
    }
    if (configuredType !== 'sqlite' && configuredType !== 'api') {
      throw new Error(
        `${typeVar} must be one of sqlite or api; received ${configuredType}`,
      );
    }
    if (configuredType === 'sqlite') {
      const connectionVar = `${prefix}_CONNECTION_STRING`;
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
      const connectionResult = z.string()
        .trim()
        .min(1, `${connectionVar} is required for ${configuredType} system ${name}`)
        .safeParse(environment[connectionVar]);
      if (!connectionResult.success) {
        throw new Error(
          `${connectionVar} is required for ${configuredType} system ${name}`,
        );
      }
      systems[name] = {
        type: 'sqlite',
        connectionString: resolveSqlitePath(connectionResult.data),
      };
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
    const apiResult = z.object({
      apiUrl: z.string()
        .trim()
        .min(1, `${urlVar} is required for api system ${name}`)
        .pipe(z.url(`${urlVar} must be a valid URL`)),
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
          : `${urlVar} must be a valid URL`;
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
