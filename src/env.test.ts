import { describe, it, expect } from 'vitest';
import { envSchema } from './env.js';

describe('env schema', () => {
  describe('defaults', () => {
    it('should apply default HMAC_VERIFY=false when not set', () => {
      const result = envSchema.parse({});
      expect(result.HMAC_VERIFY).toBe('false');
    });

    it('should apply default PORT=3000 when not set', () => {
      const result = envSchema.parse({});
      expect(result.PORT).toBe(3000);
    });

    it('should apply default NODE_ENV=development when not set', () => {
      const result = envSchema.parse({});
      expect(result.NODE_ENV).toBe('development');
    });

    it('should leave ZELLIS_WEBHOOK_SECRET undefined when not set and HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.ZELLIS_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should leave CORE_MCP_URL undefined when not set', () => {
      const result = envSchema.parse({});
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

    it('should accept string value when HMAC_VERIFY=true', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        ZELLIS_WEBHOOK_SECRET: 'my-secret-key',
      });
      expect(result.ZELLIS_WEBHOOK_SECRET).toBe('my-secret-key');
    });
  });

  describe('PORT validation', () => {
    it('should coerce PORT string to number', () => {
      const result = envSchema.parse({ PORT: '8080' });
      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
    });

    it('should reject PORT = 0', () => {
      expect(() => {
        envSchema.parse({ PORT: '0' });
      }).toThrow();
    });

    it('should reject negative PORT', () => {
      expect(() => {
        envSchema.parse({ PORT: '-1' });
      }).toThrow();
    });

    it('should accept PORT > 0', () => {
      const result = envSchema.parse({ PORT: '5000' });
      expect(result.PORT).toBe(5000);
    });

    it('should use default PORT=3000 when not provided', () => {
      const result = envSchema.parse({});
      expect(result.PORT).toBe(3000);
    });
  });

  describe('CORE_MCP_URL validation', () => {
    it('should accept valid URL', () => {
      const result = envSchema.parse({ CORE_MCP_URL: 'http://localhost:9000' });
      expect(result.CORE_MCP_URL).toBe('http://localhost:9000');
    });

    it('should accept https URL', () => {
      const result = envSchema.parse({ CORE_MCP_URL: 'https://core.example.com' });
      expect(result.CORE_MCP_URL).toBe('https://core.example.com');
    });

    it('should leave undefined when not set', () => {
      const result = envSchema.parse({});
      expect(result.CORE_MCP_URL).toBeUndefined();
    });

    it('should reject invalid URL', () => {
      expect(() => {
        envSchema.parse({ CORE_MCP_URL: 'not-a-url' });
      }).toThrow();
    });
  });

  describe('NODE_ENV validation', () => {
    it('should accept development', () => {
      const result = envSchema.parse({ NODE_ENV: 'development' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should accept production', () => {
      const result = envSchema.parse({ NODE_ENV: 'production' });
      expect(result.NODE_ENV).toBe('production');
    });

    it('should accept test', () => {
      const result = envSchema.parse({ NODE_ENV: 'test' });
      expect(result.NODE_ENV).toBe('test');
    });

    it('should reject invalid NODE_ENV', () => {
      expect(() => {
        envSchema.parse({ NODE_ENV: 'staging' });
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
});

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
});
