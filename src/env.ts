// SPDX-License-Identifier: Apache-2.0
import dotenv from 'dotenv';
import path from 'node:path';
import { z } from 'zod';
import type {
  ApiSystemConnection,
  SqliteSystemConnection,
  SystemConnection,
  SystemConnections,
} from './engine/contracts/action-delivery-driver.js';
import {
  validateRegistry,
  type SystemRegistryEntry,
} from './systems/registry.js';

// Load environment variables from .env file if it exists and not in test mode
// In test mode, dotenv will not override environment variables set by vitest
if (process.env.NODE_ENV !== 'test') {
  dotenv.config();
}

export const envSchema = z
  .object({
    HMAC_VERIFY: z
      .enum(['true', 'false'])
      .default('true'),
    HR_WEBHOOK_SECRET: z
      .string()
      .optional(),
    PORT: z
      .string()
      .default('3000')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0 || num > 65535) {
          throw new Error('PORT must be a positive integer between 1 and 65535');
        }
        return num;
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
    PROCESSING_INTERVAL_SECONDS: z
      .string()
      .default('10')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error(
            'PROCESSING_INTERVAL_SECONDS must be a positive integer',
          );
        }
        return num;
      }),
    TRIGGER_PROCESSING_MAX_ATTEMPTS: z
      .string()
      .default('3')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error(
            'TRIGGER_PROCESSING_MAX_ATTEMPTS must be a positive integer',
          );
        }
        return num;
      }),
    ACTION_DELIVERY_MAX_ATTEMPTS: z
      .string()
      .default('3')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error(
            'ACTION_DELIVERY_MAX_ATTEMPTS must be a positive integer',
          );
        }
        return num;
      }),
    STUCK_THRESHOLD_SECONDS: z
      .string()
      .default('300')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('STUCK_THRESHOLD_SECONDS must be a positive integer');
        }
        return num;
      }),
    CLEANUP_INTERVAL_SECONDS: z
      .string()
      .default('3600')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error(
            'CLEANUP_INTERVAL_SECONDS must be a positive integer',
          );
        }
        return num;
      }),
    RETENTION_DAYS: z
      .string()
      .default('30')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('RETENTION_DAYS must be a positive integer (use a large value like 36500 for ~100 years if retention is not desired)');
        }
        return num;
      })
      .describe('Number of days to retain authoritative APP records.'),
    SYNC_LOG_RETENTION_DAYS: z
      .string()
      .default('30')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error(
            'SYNC_LOG_RETENTION_DAYS must be a positive integer',
          );
        }
        return num;
      })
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

type ConfigType = z.infer<typeof envSchema>;

export type SqliteSystemConfig = SqliteSystemConnection;
export type ApiSystemConfig = ApiSystemConnection;
export type SystemConfig = SystemConnection;
export type SystemConfigs = SystemConnections;

function resolveSqlitePath(connectionString: string): string {
  return connectionString === ':memory:'
    ? connectionString
    : path.resolve(process.cwd(), connectionString);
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

    const prefix = name.toUpperCase();
    const typeVar = `${prefix}_CONNECTION_TYPE`;
    const configuredType = name === 'app'
      ? environment.APP_CONNECTION_TYPE
      : environment[typeVar];

    if (name === 'app' && !configuredType) {
      throw new Error('APP_CONNECTION_TYPE is required');
    }
    if (name !== 'app' && !configuredType) {
      continue;
    }
    if (configuredType !== 'sqlite' && configuredType !== 'api') {
      throw new Error(
        `${typeVar} must be one of sqlite or api; received ${configuredType}`,
      );
    }
    if (name === 'app' && configuredType !== 'sqlite') {
      throw new Error(
        'APP_CONNECTION_TYPE must be sqlite; APP api connections are not supported',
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

let parsedEnv: ConfigType;
try {
  parsedEnv = envSchema.parse(process.env);
} catch (error) {
  const message = formatValidationError(error);
  console.error(`[env] Configuration validation failed: ${message}`);
  process.exit(1);
}

const systemConfigs: SystemConfigs = {};

export const config: Readonly<{
  hmacVerify: ConfigType['HMAC_VERIFY'];
  hrWebhookSecret: ConfigType['HR_WEBHOOK_SECRET'];
  webhookSecrets: Record<string, string>;
  port: ConfigType['PORT'];
  nodeEnv: ConfigType['NODE_ENV'];
  mockOutbound: ConfigType['MOCK_OUTBOUND'];
  processingIntervalSeconds: ConfigType['PROCESSING_INTERVAL_SECONDS'];
  triggerProcessingMaxAttempts: ConfigType['TRIGGER_PROCESSING_MAX_ATTEMPTS'];
  actionDeliveryMaxAttempts: ConfigType['ACTION_DELIVERY_MAX_ATTEMPTS'];
  stuckThresholdSeconds: ConfigType['STUCK_THRESHOLD_SECONDS'];
  cleanupIntervalSeconds: ConfigType['CLEANUP_INTERVAL_SECONDS'];
  retentionDays: ConfigType['RETENTION_DAYS'];
  syncLogRetentionDays: ConfigType['SYNC_LOG_RETENTION_DAYS'];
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
