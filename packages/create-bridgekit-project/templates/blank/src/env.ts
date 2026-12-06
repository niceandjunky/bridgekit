// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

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
  APP_CONNECTION_TYPE: z.literal('sqlite'),
  APP_CONNECTION_STRING: z.string().trim().min(1),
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
