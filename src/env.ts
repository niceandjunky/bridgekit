// SPDX-License-Identifier: Apache-2.0
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  SYSTEM_REGISTRY,
  validateRegistry,
  type DatabaseType,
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
    APP_DB_DRIVER: z
      .enum(['sqlite', 'postgres', 'mysql', 'mariadb'])
      .default('sqlite'),
    LEARNING_API_URL: z
      .string()
      .url()
      .optional(),
    LEARNING_API_TOKEN: z
      .string()
      .min(1)
      .optional(),
    PROCESSING_INTERVAL_MS: z
      .string()
      .default('10000')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('PROCESSING_INTERVAL_MS must be a positive integer');
        }
        return num;
      }),
    TRIGGER_PROCESSING_MAX_ATTEMPTS: z
      .string()
      .default('5')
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
      .default('5')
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
    CLEANUP_INTERVAL_MS: z
      .string()
      .default('3600000')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('CLEANUP_INTERVAL_MS must be a positive integer');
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

    if (
      data.NODE_ENV === 'production' &&
      data.MOCK_OUTBOUND !== 'true' &&
      (!data.LEARNING_API_URL || !data.LEARNING_API_TOKEN)
    ) {
      if (!data.LEARNING_API_URL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'LEARNING_API_URL is required for production outbound processing',
          path: ['LEARNING_API_URL'],
        });
      }
      if (!data.LEARNING_API_TOKEN) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'LEARNING_API_TOKEN is required for production outbound processing',
          path: ['LEARNING_API_TOKEN'],
        });
      }
    }

    if (data.APP_DB_DRIVER !== 'sqlite') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `APP_DB_DRIVER=${data.APP_DB_DRIVER} is Planned; the only Current APP Database driver is sqlite`,
        path: ['APP_DB_DRIVER'],
      });
    }
  });

type ConfigType = z.infer<typeof envSchema>;

export interface SystemConfig {
  type: DatabaseType;
  connection: string;
  ssl: boolean;
  sslCaPath?: string;
  pollIntervalMinutes: number;
}

export type SystemConfigs = Readonly<Record<string, SystemConfig>>;

export function getRequiredEnvVars(
  type: DatabaseType,
  systemName?: string,
): readonly string[] {
  const name = systemName ?? ({
    sqlite: 'APP',
    postgres: 'HR',
    mysql: 'LEARNING',
    mariadb: 'LEARNING',
  })[type];
  return [`${name.toUpperCase()}_DB_CONNECTION`];
}

export function validateSystemConfigs(
  environment: Readonly<Record<string, string | undefined>> = process.env,
  registry: Readonly<Record<string, SystemRegistryEntry>> = SYSTEM_REGISTRY,
): SystemConfigs {
  validateRegistry(registry);
  const selectedAppDriver = environment.APP_DB_DRIVER ?? registry.app?.type ?? 'sqlite';
  if (selectedAppDriver !== 'sqlite') {
    throw new Error(
      `APP_DB_DRIVER=${selectedAppDriver} is Planned; the only Current APP Database driver is sqlite`,
    );
  }
  const systems: Record<string, SystemConfig> = {};
  const defaultPollIntervals: Record<string, number> = {
    app: 360,
    hr: 360,
    learning: 60,
  };

  for (const [name, system] of Object.entries(registry)) {
    if (!system.enabled) continue;

    const prefix = name.toUpperCase();
    const connectionVar = getRequiredEnvVars(system.type, name)[0];
    const pollVar = `${prefix}_POLL_INTERVAL_MINUTES`;
    const sslVar = `${prefix}_DB_SSL`;
    const caVar = `${prefix}_DB_SSL_CA_PATH`;

    const connectionResult = z.string()
      .trim()
      .min(1, `${connectionVar} is required for enabled system ${name}`)
      .safeParse(environment[connectionVar]);
    if (!connectionResult.success) {
      throw new Error(`${connectionVar} is required for enabled system ${name}`);
    }

    const systemSchema = z.object({
      connection: z.string().trim().min(1),
      ssl: z.enum(['true', 'false']).default('false'),
      sslCaPath: z.string().optional(),
      pollIntervalMinutes: z
        .string()
        .default(String(defaultPollIntervals[name] ?? 360))
        .transform((value, ctx) => {
          const parsed = Number(value);
          if (!Number.isInteger(parsed) || parsed <= 0) {
            ctx.addIssue({ code: 'custom', message: `${pollVar} must be a positive integer` });
            return z.NEVER;
          }
          return parsed;
        }),
    });

    const parsed = systemSchema.parse({
      connection: connectionResult.data,
      ssl: environment[sslVar] ?? environment.DB_SSL,
      sslCaPath: environment[caVar] ?? environment.DB_SSL_CA_PATH,
      pollIntervalMinutes: environment[pollVar],
    });

    systems[name] = {
      type: system.type,
      connection: parsed.connection,
      ssl: parsed.ssl === 'true',
      sslCaPath: parsed.sslCaPath,
      pollIntervalMinutes: parsed.pollIntervalMinutes,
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

let systemConfigs: SystemConfigs;
try {
  systemConfigs = validateSystemConfigs(process.env);
} catch (error) {
  if (process.env.NODE_ENV === 'test') {
    systemConfigs = {};
  } else {
    const message = formatValidationError(error);
    console.error(`[env] Configuration validation failed: ${message}`);
    process.exit(1);
  }
}

export const config: Readonly<{
  hmacVerify: ConfigType['HMAC_VERIFY'];
  hrWebhookSecret: ConfigType['HR_WEBHOOK_SECRET'];
  webhookSecrets: Record<string, string>;
  port: ConfigType['PORT'];
  nodeEnv: ConfigType['NODE_ENV'];
  mockOutbound: ConfigType['MOCK_OUTBOUND'];
  appDatabaseDriver: ConfigType['APP_DB_DRIVER'];
  learningApiUrl: ConfigType['LEARNING_API_URL'];
  learningApiToken: ConfigType['LEARNING_API_TOKEN'];
  processingIntervalMs: ConfigType['PROCESSING_INTERVAL_MS'];
  triggerProcessingMaxAttempts: ConfigType['TRIGGER_PROCESSING_MAX_ATTEMPTS'];
  actionDeliveryMaxAttempts: ConfigType['ACTION_DELIVERY_MAX_ATTEMPTS'];
  stuckThresholdSeconds: ConfigType['STUCK_THRESHOLD_SECONDS'];
  cleanupIntervalMs: ConfigType['CLEANUP_INTERVAL_MS'];
  retentionDays: ConfigType['RETENTION_DAYS'];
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
  appDatabaseDriver: parsedEnv.APP_DB_DRIVER,
  learningApiUrl: parsedEnv.LEARNING_API_URL,
  learningApiToken: parsedEnv.LEARNING_API_TOKEN,
  processingIntervalMs: parsedEnv.PROCESSING_INTERVAL_MS,
  triggerProcessingMaxAttempts: parsedEnv.TRIGGER_PROCESSING_MAX_ATTEMPTS,
  actionDeliveryMaxAttempts: parsedEnv.ACTION_DELIVERY_MAX_ATTEMPTS,
  stuckThresholdSeconds: parsedEnv.STUCK_THRESHOLD_SECONDS,
  cleanupIntervalMs: parsedEnv.CLEANUP_INTERVAL_MS,
  retentionDays: parsedEnv.RETENTION_DAYS,
  systemConfigs,
};
