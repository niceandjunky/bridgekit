// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { envSchema } from './env.js';

describe('Example environment defaults', () => {
  it('uses Mock Outbound Mode for default development configuration', () => {
    expect(envSchema.parse({ HMAC_VERIFY: 'false' }).MOCK_OUTBOUND).toBe('true');
  });
});
