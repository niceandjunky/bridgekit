// SPDX-License-Identifier: Apache-2.0
/**
 * Payload Validator
 * 
 * Pure validation logic for CloudEvents v1.0 payloads and event type formats.
 * No dependencies; testable in isolation.
 */

import { z } from 'zod';

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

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
  data: z.unknown().optional(),
});

export type CloudEvent = z.infer<typeof CloudEventSchema>;

/**
 * Event type format validation
 * Events are formatted as {system}-{name} (e.g., 'new-employee-joins', 'candidate-applied')
 */
export const EventTypeSchema = z.string().min(1);

export type EventType = z.infer<typeof EventTypeSchema>;

export class PayloadValidator {
  /**
   * Validate a CloudEvents v1.0 payload.
   * 
   * @param payload - The incoming payload to validate
   * @returns The validated CloudEvent object
   * @throws ValidationError if the payload is invalid
   */
  validate(payload: unknown): CloudEvent {
    const result = CloudEventSchema.safeParse(payload);
    if (!result.success) {
      const details = result.error.issues.map((issue) => {
        const path = issue.path.join('.');
        return path ? `${path}: ${issue.message}` : issue.message;
      }).join('; ');
      throw new ValidationError(`Invalid CloudEvents payload: ${details}`);
    }
    return result.data;
  }

  /**
   * Validate event type format.
   * 
   * @param eventType - The event type string to validate
   * @returns The validated event type
   * @throws ValidationError if the event type is invalid
   */
  validateEventType(eventType: string): EventType {
    const result = EventTypeSchema.safeParse(eventType);
    if (!result.success) {
      throw new ValidationError(`Invalid event type: ${eventType}`);
    }
    return result.data;
  }
}
