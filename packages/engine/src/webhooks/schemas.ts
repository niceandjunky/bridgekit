// SPDX-License-Identifier: Apache-2.0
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
 * Event type format validation
 * Events are formatted as {system}-{name} (e.g., 'new-employee-joins', 'candidate-applied')
 */
export const EventTypeSchema = z.string().min(1);

export type EventType = z.infer<typeof EventTypeSchema>;
