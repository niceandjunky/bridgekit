import { z } from 'zod';

export const envSchema = z
  .object({
    HMAC_VERIFY: z
      .enum(['true', 'false'])
      .default('false'),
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
        if (!Number.isInteger(num) || num <= 0) {
          throw new Error('PORT must be a positive integer');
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

let parsedEnv: ConfigType;
try {
  parsedEnv = envSchema.parse(process.env);
} catch (error) {
  const message = error instanceof z.ZodError 
    ? error.issues.map(issue => `${issue.path.join('.')}: ${issue.message}`).join('; ')
    : error instanceof Error ? error.message : String(error);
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
