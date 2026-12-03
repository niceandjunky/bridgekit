// SPDX-License-Identifier: Apache-2.0
/**
 * Payload Validator Tests
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'crypto';
import { PayloadValidator, ValidationError } from '../../src/webhooks/payload-validator.js';

function createValidCloudEvent(overrides: Record<string, unknown> = {}) {
  return {
    specversion: '1.0',
    type: 'com.source.record.joined',
    source: 'https://example.com/source',
    id: randomUUID(),
    time: new Date().toISOString(),
    datacontenttype: 'application/json',
    data: {
      employeeId: 'emp-123',
      firstName: 'Jane',
      lastName: 'Doe',
      email: 'jane.doe@example.com',
    },
    ...overrides,
  };
}

describe('PayloadValidator', () => {
  let validator: PayloadValidator;

  describe('validate()', () => {
    beforeEach(() => {
      validator = new PayloadValidator();
    });

    it('accepts valid CloudEvent', () => {
      const cloudEvent = createValidCloudEvent();
      const result = validator.validate(cloudEvent);
      expect(result).toEqual(cloudEvent);
    });

    it('accepts CloudEvent with minimal fields', () => {
      const cloudEvent = {
        specversion: '1.0',
        type: 'com.example.event',
        source: 'https://example.com',
        id: randomUUID(),
      };
      const result = validator.validate(cloudEvent);
      expect(result).toEqual(cloudEvent);
    });

    it('rejects CloudEvent with invalid specversion', () => {
      const cloudEvent = createValidCloudEvent({ specversion: '0.3' });
      expect(() => validator.validate(cloudEvent)).toThrow(ValidationError);
    });

    it('rejects CloudEvent with missing type', () => {
      const cloudEvent: Record<string, unknown> = createValidCloudEvent();
      delete cloudEvent.type;
      expect(() => validator.validate(cloudEvent)).toThrow(ValidationError);
    });

    it('rejects CloudEvent with missing source', () => {
      const cloudEvent: Record<string, unknown> = createValidCloudEvent();
      delete cloudEvent.source;
      expect(() => validator.validate(cloudEvent)).toThrow(ValidationError);
    });

    it('rejects CloudEvent with missing id', () => {
      const cloudEvent: Record<string, unknown> = createValidCloudEvent();
      delete cloudEvent.id;
      expect(() => validator.validate(cloudEvent)).toThrow(ValidationError);
    });

    it('rejects CloudEvent with invalid time (not ISO 8601)', () => {
      const cloudEvent = createValidCloudEvent({ time: 'not-a-date' });
      expect(() => validator.validate(cloudEvent)).toThrow(ValidationError);
    });

    it('rejects null payload', () => {
      expect(() => validator.validate(null)).toThrow(ValidationError);
    });

    it('rejects undefined payload', () => {
      expect(() => validator.validate(undefined)).toThrow(ValidationError);
    });

    it('rejects string payload', () => {
      expect(() => validator.validate('{"specversion": "1.0"}')).toThrow(ValidationError);
    });
  });

  describe('validateEventType()', () => {
    beforeEach(() => {
      validator = new PayloadValidator();
    });

    it('accepts valid event type', () => {
      const result = validator.validateEventType('com.source.record.joined');
      expect(result).toBe('com.source.record.joined');
    });

    it('accepts event type with hyphens', () => {
      const result = validator.validateEventType('new-record-joins');
      expect(result).toBe('new-record-joins');
    });

    it('accepts event type with dots', () => {
      const result = validator.validateEventType('com.example.test');
      expect(result).toBe('com.example.test');
    });

    it('rejects empty event type', () => {
      expect(() => validator.validateEventType('')).toThrow(ValidationError);
    });
  });
});
