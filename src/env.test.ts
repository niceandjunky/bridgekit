import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { envSchema, formatValidationError } from './env.js';

describe('env schema', () => {
  describe('defaults', () => {
    it('should apply default HMAC_VERIFY=true when not set', () => {
      const result = envSchema.parse({ ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.HMAC_VERIFY).toBe('true');
    });

    it('should apply default PORT=3000 when not set', () => {
      const result = envSchema.parse({ ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(3000);
    });

    it('should apply default NODE_ENV=development when not set', () => {
      const result = envSchema.parse({ ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should leave ZELLIS_WEBHOOK_SECRET undefined when not set and HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.ZELLIS_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should leave CORE_MCP_URL undefined when not set', () => {
      const result = envSchema.parse({ ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.CORE_MCP_URL).toBeUndefined();
    });
  });

  describe('HMAC_VERIFY validation', () => {
    it('should accept HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.HMAC_VERIFY).toBe('false');
    });

    it('should accept HMAC_VERIFY=true with secret', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        ZELLIS_WEBHOOK_SECRET: 'test-secret',
      });
      expect(result.HMAC_VERIFY).toBe('true');
    });

    it('should reject invalid HMAC_VERIFY values', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'maybe' });
      }).toThrow();
    });
  });

  describe('ZELLIS_WEBHOOK_SECRET validation', () => {
    it('should allow undefined when HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.ZELLIS_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should require value when HMAC_VERIFY=true', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true' });
      }).toThrow(/ZELLIS_WEBHOOK_SECRET is required when HMAC_VERIFY is true/);
    });

    it('should require non-empty string when HMAC_VERIFY=true', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        ZELLIS_WEBHOOK_SECRET: 'my-secret-key',
      });
      expect(result.ZELLIS_WEBHOOK_SECRET).toBe('my-secret-key');
    });

    it('should require ZELLIS_WEBHOOK_SECRET with empty string when HMAC_VERIFY=true', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true', ZELLIS_WEBHOOK_SECRET: '' });
      }).toThrow(/ZELLIS_WEBHOOK_SECRET is required when HMAC_VERIFY is true/);
    });
  });

  describe('PORT validation', () => {
    it('should coerce PORT string to number', () => {
      const result = envSchema.parse({ PORT: '8080', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
    });

    it('should reject PORT = 0', () => {
      expect(() => {
        envSchema.parse({ PORT: '0', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should reject negative PORT', () => {
      expect(() => {
        envSchema.parse({ PORT: '-1', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should accept PORT > 0', () => {
      const result = envSchema.parse({ PORT: '5000', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(5000);
    });

    it('should use default PORT=3000 when not provided', () => {
      const result = envSchema.parse({ ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(3000);
    });

    it('should reject PORT > 65535', () => {
      expect(() => {
        envSchema.parse({ PORT: '65536', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should accept PORT at upper boundary 65535', () => {
      const result = envSchema.parse({ PORT: '65535', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(65535);
    });

    it('should accept PORT at lower boundary 1', () => {
      const result = envSchema.parse({ PORT: '1', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(1);
    });

    it('should fail validation with non-numeric PORT string', () => {
      expect(() => {
        envSchema.parse({ PORT: 'not-a-number', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should fail validation with float PORT string', () => {
      expect(() => {
        envSchema.parse({ PORT: '3000.5', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });
  });

  describe('CORE_MCP_URL validation', () => {
    it('should accept valid URL', () => {
      const result = envSchema.parse({ CORE_MCP_URL: 'http://localhost:9000', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.CORE_MCP_URL).toBe('http://localhost:9000');
    });

    it('should accept https URL', () => {
      const result = envSchema.parse({ CORE_MCP_URL: 'https://core.example.com', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.CORE_MCP_URL).toBe('https://core.example.com');
    });

    it('should leave undefined when not set', () => {
      const result = envSchema.parse({ ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.CORE_MCP_URL).toBeUndefined();
    });

    it('should reject invalid URL', () => {
      expect(() => {
        envSchema.parse({ CORE_MCP_URL: 'not-a-url', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });
  });

  describe('NODE_ENV validation', () => {
    it('should accept development', () => {
      const result = envSchema.parse({ NODE_ENV: 'development', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should accept production', () => {
      const result = envSchema.parse({ NODE_ENV: 'production', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('production');
    });

    it('should accept test', () => {
      const result = envSchema.parse({ NODE_ENV: 'test', ZELLIS_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('test');
    });

    it('should reject invalid NODE_ENV', () => {
      expect(() => {
        envSchema.parse({ NODE_ENV: 'staging', ZELLIS_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });
  });

  describe('full valid configurations', () => {
    it('should validate a full configuration with HMAC_VERIFY=false', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'false',
        CORE_MCP_URL: 'http://core:9000',
        PORT: '3000',
        NODE_ENV: 'development',
      });

      expect(result.HMAC_VERIFY).toBe('false');
      expect(result.ZELLIS_WEBHOOK_SECRET).toBeUndefined();
      expect(result.CORE_MCP_URL).toBe('http://core:9000');
      expect(result.PORT).toBe(3000);
      expect(result.NODE_ENV).toBe('development');
    });

    it('should validate a full configuration with HMAC_VERIFY=true', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        ZELLIS_WEBHOOK_SECRET: 'secret-key-12345',
        CORE_MCP_URL: 'http://core:9000',
        PORT: '8080',
        NODE_ENV: 'production',
      });

      expect(result.HMAC_VERIFY).toBe('true');
      expect(result.ZELLIS_WEBHOOK_SECRET).toBe('secret-key-12345');
      expect(result.CORE_MCP_URL).toBe('http://core:9000');
      expect(result.PORT).toBe(8080);
      expect(result.NODE_ENV).toBe('production');
    });
  });

  describe('error handling and validation logic', () => {
    it('should throw ZodError when HMAC_VERIFY is true and secret is missing', () => {
      const error = expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true' });
      }).toThrow();
    });

    it('should throw when PORT is not an integer', () => {
      expect(() => {
        envSchema.parse({ PORT: 'abc' });
      }).toThrow(/PORT must be a positive integer between 1 and 65535/);
    });

    it('should throw when CORE_MCP_URL is not a valid URL', () => {
      expect(() => {
        envSchema.parse({ CORE_MCP_URL: 'just-some-text' });
      }).toThrow();
    });
  });
});

// Tests below are out of spec scope but verify critical safety properties
// on runtime config loading and error formatting. Worth the coverage.
describe('config object', () => {
  it('should export a readonly config object with correct properties', async () => {
    const { config } = await import('./env.js');
    expect(config).toBeDefined();
    expect(typeof config).toBe('object');
    expect(config).toHaveProperty('hmacVerify');
    expect(config).toHaveProperty('zellisWebhookSecret');
    expect(config).toHaveProperty('coreMcpUrl');
    expect(config).toHaveProperty('port');
    expect(config).toHaveProperty('nodeEnv');
  });

  it('should have correct types for config properties', async () => {
    const { config } = await import('./env.js');
    expect(typeof config.hmacVerify).toBe('string');
    expect(typeof config.port).toBe('number');
    expect(typeof config.nodeEnv).toBe('string');
  });

  it('should have hmacVerify default to true', async () => {
    const { config } = await import('./env.js');
    expect(config.hmacVerify).toBe('true');
  });

  it('should have port default to 3000', async () => {
    const { config } = await import('./env.js');
    expect(config.port).toBe(3000);
  });

  it('should have nodeEnv be a valid enum value', async () => {
    const { config } = await import('./env.js');
    expect(['development', 'production', 'test']).toContain(config.nodeEnv);
  });
});

// Tests below verify error formatting logic on critical validation paths.
// Out of spec scope but essential for startup error clarity and debugging.
describe('formatValidationError', () => {
  it('should format ZodError with single issue', () => {
    const error = new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        message: 'Invalid value',
        path: ['PORT'],
        fatal: false,
      },
    ]);
    const result = formatValidationError(error);
    expect(result).toBe('PORT: Invalid value');
  });

  it('should format ZodError with multiple issues', () => {
    const error = new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        message: 'Invalid port',
        path: ['PORT'],
        fatal: false,
      },
      {
        code: z.ZodIssueCode.custom,
        message: 'Secret required',
        path: ['ZELLIS_WEBHOOK_SECRET'],
        fatal: false,
      },
    ]);
    const result = formatValidationError(error);
    expect(result).toBe('PORT: Invalid port; ZELLIS_WEBHOOK_SECRET: Secret required');
  });

  it('should format nested path errors', () => {
    const error = new z.ZodError([
      {
        code: z.ZodIssueCode.custom,
        message: 'Error message',
        path: ['nested', 'field'],
        fatal: false,
      },
    ]);
    const result = formatValidationError(error);
    expect(result).toBe('nested.field: Error message');
  });

  it('should format Error instances', () => {
    const error = new Error('Something went wrong');
    const result = formatValidationError(error);
    expect(result).toBe('Something went wrong');
  });

  it('should format non-Error objects', () => {
    const result = formatValidationError('string error');
    expect(result).toBe('string error');
  });

  it('should handle null or undefined gracefully', () => {
    const result1 = formatValidationError(null);
    expect(result1).toBe('null');

    const result2 = formatValidationError(undefined);
    expect(result2).toBe('undefined');
  });
});

