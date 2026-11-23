import dotenv from 'dotenv';
import { z } from 'zod';
import { SYSTEM_REGISTRY, validateRegistry, type DatabaseType } from './systems/registry.js';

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
    SHIPPING_DRIVER: z
      .enum(['mcp_rpc', 'none'])
      .default('mcp_rpc')
      .describe('Set to "none" to disable the shipping worker and keep records in SQLite indefinitely'),
    SHIPPING_URL: z
      .string()
      .url()
      .optional(),
    SHIPPING_SECRET: z
      .string()
      .optional(),
    ACTION_OVERRIDE_TOKEN: z
      .string()
      .min(1)
      .optional(),
    SHIPPING_INTERVAL_MS: z
      .string()
      .default('60000')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('SHIPPING_INTERVAL_MS must be a positive integer');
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
    RETENTION_DAYS_SHIPPED: z
      .string()
      .default('7')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('RETENTION_DAYS_SHIPPED must be a positive integer (use a large value like 36500 for ~100 years if retention is not desired)');
        }
        return num;
      })
      .describe('Number of days to retain shipped records. Must be positive; zero is not allowed. Use large values (e.g., 36500 ≈ 100 years) to effectively keep records indefinitely.'),
    RETENTION_DAYS_UNSHIPPED: z
      .string()
      .default('30')
      .transform((val) => {
        const num = Number(val);
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('RETENTION_DAYS_UNSHIPPED must be a positive integer (use a large value like 36500 for ~100 years if retention is not desired)');
        }
        return num;
      })
      .describe('Number of days to retain unshipped records. Must be positive; zero is not allowed. Use large values (e.g., 36500 ≈ 100 years) to effectively keep records indefinitely.'),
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

    // If SHIPPING_DRIVER is 'mcp_rpc', SHIPPING_URL is required
    if (data.SHIPPING_DRIVER === 'mcp_rpc' && !data.SHIPPING_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'SHIPPING_URL is required when SHIPPING_DRIVER is set to "mcp_rpc"',
        path: ['SHIPPING_URL'],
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
  const name = systemName ?? ({ sqlite: 'APP', postgres: 'HR', mysql: 'LEARNING', mariadb: 'LEARNING' })[type];
  if (type === 'sqlite') {
    return [`${name}_DB_CONNECTION`];
  }
  return [`${name}_DB_CONNECTION`];
}

export function validateSystemConfigs(
  environment: Readonly<Record<string, string | undefined>> = process.env,
): SystemConfigs {
  validateRegistry();
  const systems: Record<string, SystemConfig> = {};
  const defaultPollIntervals: Record<string, number> = {
    app: 360,
    hr: 360,
    learning: 60,
  };

  for (const [name, system] of Object.entries(SYSTEM_REGISTRY)) {
    if (!system.enabled) continue;

    const prefix = name.toUpperCase();
    const connectionVar = `${prefix}_DB_CONNECTION`;
    const connection = environment[connectionVar];
    if (!connection?.trim()) {
      throw new Error(`${connectionVar} is required for enabled system ${name}`);
    }

    const sslValue = environment[`${prefix}_DB_SSL`] ?? environment.DB_SSL ?? 'false';
    if (!['true', 'false'].includes(sslValue)) {
      throw new Error(`${prefix}_DB_SSL must be "true" or "false"`);
    }

    const pollVar = `${prefix}_POLL_INTERVAL_MINUTES`;
    const pollValue = environment[pollVar] ?? String(defaultPollIntervals[name] ?? 360);
    const pollIntervalMinutes = Number(pollValue);
    if (!Number.isInteger(pollIntervalMinutes) || pollIntervalMinutes <= 0) {
      throw new Error(`${pollVar} must be a positive integer`);
    }

    systems[name] = {
      type: system.type,
      connection,
      ssl: sslValue === 'true',
      sslCaPath: environment[`${prefix}_DB_SSL_CA_PATH`] ?? environment.DB_SSL_CA_PATH,
      pollIntervalMinutes,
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
  shippingDriver: ConfigType['SHIPPING_DRIVER'];
  shippingUrl: ConfigType['SHIPPING_URL'];
  shippingSecret: ConfigType['SHIPPING_SECRET'];
  actionOverrideToken: ConfigType['ACTION_OVERRIDE_TOKEN'];
  shippingIntervalMs: ConfigType['SHIPPING_INTERVAL_MS'];
  stuckThresholdSeconds: ConfigType['STUCK_THRESHOLD_SECONDS'];
  cleanupIntervalMs: ConfigType['CLEANUP_INTERVAL_MS'];
  retentionDaysShipped: ConfigType['RETENTION_DAYS_SHIPPED'];
  retentionDaysUnshipped: ConfigType['RETENTION_DAYS_UNSHIPPED'];
  systemConfigs: SystemConfigs;
}> = {
  hmacVerify: parsedEnv.HMAC_VERIFY,
  hrWebhookSecret: parsedEnv.HR_WEBHOOK_SECRET,
  webhookSecrets: {
    hr: parsedEnv.HR_WEBHOOK_SECRET || '',
  },
  port: parsedEnv.PORT,
  nodeEnv: parsedEnv.NODE_ENV,
  shippingDriver: parsedEnv.SHIPPING_DRIVER,
  shippingUrl: parsedEnv.SHIPPING_URL,
  shippingSecret: parsedEnv.SHIPPING_SECRET,
  actionOverrideToken: parsedEnv.ACTION_OVERRIDE_TOKEN,
  shippingIntervalMs: parsedEnv.SHIPPING_INTERVAL_MS,
  stuckThresholdSeconds: parsedEnv.STUCK_THRESHOLD_SECONDS,
  cleanupIntervalMs: parsedEnv.CLEANUP_INTERVAL_MS,
  retentionDaysShipped: parsedEnv.RETENTION_DAYS_SHIPPED,
  retentionDaysUnshipped: parsedEnv.RETENTION_DAYS_UNSHIPPED,
  systemConfigs,
};
