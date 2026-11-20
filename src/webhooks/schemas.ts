/**
 * Webhook Validation Schemas
 * 
 * Validates incoming CloudEvents v1.0 payloads and webhook metadata.
 */

import { z } from 'zod';

/**
 * CloudEvents v1.0 JSON schema
 * See: https://cloudevents.io/
 */
export const CloudEventSchema = z.object({
  specversion: z.literal('1.0'),
  type: z.string().min(1),
  source: z.string().min(1),
  id: z.string().min(1),
  time: z.string().datetime().optional(),
  datacontenttype: z.string().optional(),
  dataschema: z.string().optional(),
  subject: z.string().optional(),
  data: z.unknown(),
});

export type CloudEvent = z.infer<typeof CloudEventSchema>;

/**
 * Trigger event types from Zellis webhooks
 * See ADR-0002: Event Type Naming & Generic Domains
 */
export const ZellisEventTypeSchema = z.enum([
  'hr-new-employee-joins',
  'hr-employee-updated',
  'hr-employee-post-changed',
  'hr-employee-left',
  'hr-rehired',
]);

export type ZellisEventType = z.infer<typeof ZellisEventTypeSchema>;
