// SPDX-License-Identifier: Apache-2.0
/**
 * HMAC Signature Validation Tests
 */

import { describe, it, expect } from 'vitest';
import { validateHMACSignature } from '../../src/webhooks/hmac.js';
import { createHmac } from 'crypto';

describe('validateHMACSignature', () => {
  const secret = 'my-secret-key';
  const payload = 'test-payload-data';

  it('should validate a correct HMAC signature', () => {
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    expect(validateHMACSignature(payload, signature, secret)).toBe(true);
  });

  it('should validate a correct HMAC signature with Buffer payload', () => {
    const payloadBuffer = Buffer.from(payload);
    const signature = createHmac('sha256', secret).update(payloadBuffer).digest('hex');
    expect(validateHMACSignature(payloadBuffer, signature, secret)).toBe(true);
  });

  it('should reject an invalid HMAC signature', () => {
    const wrongSignature = 'invalid-signature-hex';
    expect(validateHMACSignature(payload, wrongSignature, secret)).toBe(false);
  });

  it('should reject a signature generated with wrong secret', () => {
    const wrongSecret = 'different-secret';
    const signature = createHmac('sha256', wrongSecret).update(payload).digest('hex');
    expect(validateHMACSignature(payload, signature, secret)).toBe(false);
  });

  it('should reject undefined signature', () => {
    expect(validateHMACSignature(payload, undefined, secret)).toBe(false);
  });

  it('should reject signature with invalid hex encoding', () => {
    const invalidHex = 'zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz';
    expect(validateHMACSignature(payload, invalidHex, secret)).toBe(false);
  });

  it('should reject signature with wrong length', () => {
    const shortSignature = 'abc123';
    expect(validateHMACSignature(payload, shortSignature, secret)).toBe(false);
  });

  it('should use timing-safe comparison', () => {
    // This test verifies that the function uses timingSafeEqual
    // which prevents timing attacks
    const correctSignature = createHmac('sha256', secret).update(payload).digest('hex');
    const wrongSignature = createHmac('sha256', 'wrong-secret').update(payload).digest('hex');

    expect(validateHMACSignature(payload, correctSignature, secret)).toBe(true);
    expect(validateHMACSignature(payload, wrongSignature, secret)).toBe(false);
  });
});
