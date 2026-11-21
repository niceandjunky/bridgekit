import dotenv from 'dotenv';
import { z } from 'zod';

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
    ZELLIS_WEBHOOK_SECRET: z
      .string()
      .optional(),
    CORE_MCP_URL: z
      .string()
      .url()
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
  })
  .superRefine((data, ctx) => {
    // If HMAC_VERIFY is true, ZELLIS_WEBHOOK_SECRET is required
    if (data.HMAC_VERIFY === 'true' && !data.ZELLIS_WEBHOOK_SECRET) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'ZELLIS_WEBHOOK_SECRET is required when HMAC_VERIFY is true',
        path: ['ZELLIS_WEBHOOK_SECRET'],
      });
    }
  });

type ConfigType = z.infer<typeof envSchema>;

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

export const config: Readonly<{
  hmacVerify: ConfigType['HMAC_VERIFY'];
  zellisWebhookSecret: ConfigType['ZELLIS_WEBHOOK_SECRET'];
  coreMcpUrl: ConfigType['CORE_MCP_URL'];
  port: ConfigType['PORT'];
  nodeEnv: ConfigType['NODE_ENV'];
}> = {
  hmacVerify: parsedEnv.HMAC_VERIFY,
  zellisWebhookSecret: parsedEnv.ZELLIS_WEBHOOK_SECRET,
  coreMcpUrl: parsedEnv.CORE_MCP_URL,
  port: parsedEnv.PORT,
  nodeEnv: parsedEnv.NODE_ENV,
};
