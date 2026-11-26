// SPDX-License-Identifier: Apache-2.0
/**
 * HMAC Signature Validation for Webhooks
 */

import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Validate HMAC signature from X-Zip-Signature header.
 * 
 * @param payload Raw request body as string or buffer
 * @param signature The X-Zip-Signature header value
 * @param secret The webhook secret
 * @returns true if signature is valid, false otherwise
 */
export function validateHMACSignature(
  payload: string | Buffer,
  signature: string | undefined,
  secret: string
): boolean {
  if (!signature) {
    return false;
  }

  const payloadBuffer = typeof payload === 'string' ? Buffer.from(payload) : payload;
  const expectedSignature = createHmac('sha256', secret)
    .update(payloadBuffer)
    .digest('hex');

  try {
    // Use timing-safe comparison to prevent timing attacks
    return timingSafeEqual(
      Buffer.from(signature, 'hex'),
      Buffer.from(expectedSignature, 'hex')
    );
  } catch {
    // If the signature can't be parsed as hex, it's invalid
    return false;
  }
}
