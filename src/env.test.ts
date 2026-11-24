import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { envSchema, formatValidationError, getRequiredEnvVars, validateSystemConfigs } from './env.js';

describe('per-system environment configuration', () => {
  it('returns database-specific required variables', () => {
    expect(getRequiredEnvVars('sqlite')).toEqual(['APP_DB_CONNECTION']);
    expect(getRequiredEnvVars('sqlite', 'app')).toEqual(['APP_DB_CONNECTION']);
    expect(getRequiredEnvVars('postgres', 'hr')).toEqual(['HR_DB_CONNECTION']);
    expect(getRequiredEnvVars('mysql', 'learning')).toEqual(['LEARNING_DB_CONNECTION']);
    expect(getRequiredEnvVars('mariadb', 'learning')).toEqual(['LEARNING_DB_CONNECTION']);
  });

  it('validates enabled systems and exports their config', () => {
    const systems = validateSystemConfigs({
      APP_DB_CONNECTION: './data/app.db',
      HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
      LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
      HR_POLL_INTERVAL_MINUTES: '360',
    });

    expect(systems.app.connection).toBe('./data/app.db');
    expect(systems.hr.connection).toBe('postgresql://hr.example.test/bridge');
    expect(systems.learning.pollIntervalMinutes).toBe(60);
  });

  it('fails fast with clear missing-variable messages', () => {
    expect(() => validateSystemConfigs({
      APP_DB_CONNECTION: './data/app.db',
    })).toThrow(/HR_DB_CONNECTION.*required/);
  });

  it('supports SSL and polling defaults', () => {
    const systems = validateSystemConfigs({
      APP_DB_CONNECTION: './data/app.db',
      HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
      LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
    });

    expect(systems.hr.ssl).toBe(false);
    expect(systems.hr.pollIntervalMinutes).toBe(360);
  });

  it('skips disabled systems', () => {
    const systems = validateSystemConfigs({
      APP_DB_CONNECTION: './data/app.db',
      HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
      LEARNING_DB_CONNECTION: 'mysql://learning.example.test/bridge',
    });

    expect(systems).not.toHaveProperty('crm');
  });
});

describe('env schema', () => {
  describe('defaults', () => {
    it('should apply default HMAC_VERIFY=true when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.HMAC_VERIFY).toBe('true');
    });

    it('should apply default PORT=3000 when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.PORT).toBe(3000);
    });

    it('should apply default NODE_ENV=development when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should leave HR_WEBHOOK_SECRET undefined when not set and HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.HR_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should apply default SHIPPING_DRIVER=mcp_rpc when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.SHIPPING_DRIVER).toBe('mcp_rpc');
    });

    it('should apply default RETENTION_DAYS_SHIPPED=7', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.RETENTION_DAYS_SHIPPED).toBe(7);
    });

    it('should apply default RETENTION_DAYS_UNSHIPPED=30', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.RETENTION_DAYS_UNSHIPPED).toBe(30);
    });
  });

  describe('HMAC_VERIFY validation', () => {
    it('should accept HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.HMAC_VERIFY).toBe('false');
    });

    describe('Learning HTTP validation', () => {
      it('requires delivery credentials for production outbound processing', () => {
        expect(() => envSchema.parse({
          HMAC_VERIFY: 'false',
          NODE_ENV: 'production',
          SHIPPING_DRIVER: 'none',
          MOCK_OUTBOUND: 'false',
        })).toThrow(/LEARNING_API_URL/);
      });

      it('allows production mock mode without Learning credentials', () => {
        expect(() => envSchema.parse({
          HMAC_VERIFY: 'false',
          NODE_ENV: 'production',
          SHIPPING_DRIVER: 'none',
          MOCK_OUTBOUND: 'true',
        })).not.toThrow();
      });
    });

    it('should accept HMAC_VERIFY=true with secret', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        HR_WEBHOOK_SECRET: 'test-secret',
        SHIPPING_URL: 'http://localhost:3000',
      });
      expect(result.HMAC_VERIFY).toBe('true');
    });

    it('should reject invalid HMAC_VERIFY values', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'maybe', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });
  });

  describe('HR_WEBHOOK_SECRET validation', () => {
    it('should allow undefined when HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.HR_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should require value when HMAC_VERIFY=true', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow(/HR_WEBHOOK_SECRET is required when HMAC_VERIFY is true/);
    });

    it('should require non-empty string when HMAC_VERIFY=true', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        HR_WEBHOOK_SECRET: 'my-secret-key',
        SHIPPING_URL: 'http://localhost:3000',
      });
      expect(result.HR_WEBHOOK_SECRET).toBe('my-secret-key');
    });

    it('should require HR_WEBHOOK_SECRET with empty string when HMAC_VERIFY=true', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true', HR_WEBHOOK_SECRET: '', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow(/HR_WEBHOOK_SECRET is required when HMAC_VERIFY is true/);
    });
  });

  describe('PORT validation', () => {
    it('should coerce PORT string to number', () => {
      const result = envSchema.parse({ PORT: '8080', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
    });

    it('should reject PORT = 0', () => {
      expect(() => {
        envSchema.parse({ PORT: '0', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });

    it('should reject negative PORT', () => {
      expect(() => {
        envSchema.parse({ PORT: '-1', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });

    it('should accept PORT > 0', () => {
      const result = envSchema.parse({ PORT: '5000', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.PORT).toBe(5000);
    });

    it('should use default PORT=3000 when not provided', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.PORT).toBe(3000);
    });

    it('should reject PORT > 65535', () => {
      expect(() => {
        envSchema.parse({ PORT: '65536', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });

    it('should accept PORT at upper boundary 65535', () => {
      const result = envSchema.parse({ PORT: '65535', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.PORT).toBe(65535);
    });

    it('should accept PORT at lower boundary 1', () => {
      const result = envSchema.parse({ PORT: '1', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.PORT).toBe(1);
    });

    it('should fail validation with non-numeric PORT string', () => {
      expect(() => {
        envSchema.parse({ PORT: 'not-a-number', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });

    it('should fail validation with float PORT string', () => {
      expect(() => {
        envSchema.parse({ PORT: '3000.5', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });
  });

  describe('NODE_ENV validation', () => {
    it('should accept development', () => {
      const result = envSchema.parse({ NODE_ENV: 'development', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should accept production', () => {
      const result = envSchema.parse({
        NODE_ENV: 'production',
        MOCK_OUTBOUND: 'true',
        HR_WEBHOOK_SECRET: 'test',
        SHIPPING_URL: 'http://localhost:3000',
      });
      expect(result.NODE_ENV).toBe('production');
    });

    it('should accept test', () => {
      const result = envSchema.parse({ NODE_ENV: 'test', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      expect(result.NODE_ENV).toBe('test');
    });

    it('should reject invalid NODE_ENV', () => {
      expect(() => {
        envSchema.parse({ NODE_ENV: 'staging', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });
  });

  describe('SHIPPING_DRIVER and SHIPPING_URL validation', () => {
    it('should accept SHIPPING_DRIVER=none without SHIPPING_URL', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_DRIVER: 'none' });
      expect(result.SHIPPING_DRIVER).toBe('none');
      expect(result.SHIPPING_URL).toBeUndefined();
    });

    it('should accept SHIPPING_DRIVER=mcp_rpc with SHIPPING_URL', () => {
      const result = envSchema.parse({
        HR_WEBHOOK_SECRET: 'test',
        SHIPPING_DRIVER: 'mcp_rpc',
        SHIPPING_URL: 'http://localhost:9000',
      });
      expect(result.SHIPPING_DRIVER).toBe('mcp_rpc');
      expect(result.SHIPPING_URL).toBe('http://localhost:9000');
    });

    it('should require SHIPPING_URL when SHIPPING_DRIVER=mcp_rpc', () => {
      expect(() => {
        envSchema.parse({
          HR_WEBHOOK_SECRET: 'test',
          SHIPPING_DRIVER: 'mcp_rpc',
        });
      }).toThrow();
    });

    it('should default SHIPPING_DRIVER to mcp_rpc and require SHIPPING_URL', () => {
      expect(() => {
        envSchema.parse({ HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should accept SHIPPING_URL with mcp_rpc driver', () => {
      const result = envSchema.parse({
        SHIPPING_DRIVER: 'mcp_rpc',
        SHIPPING_URL: 'https://core.example.com/rpc',
        HR_WEBHOOK_SECRET: 'test',
      });
      expect(result.SHIPPING_URL).toBe('https://core.example.com/rpc');
    });

    it('should reject invalid SHIPPING_URL format', () => {
      expect(() => {
        envSchema.parse({
          SHIPPING_DRIVER: 'mcp_rpc',
          SHIPPING_URL: 'not-a-url',
          HR_WEBHOOK_SECRET: 'test',
        });
      }).toThrow(/Invalid url/i);
    });
  });

  describe('RETENTION_DAYS validation', () => {
    it('should accept positive RETENTION_DAYS_SHIPPED', () => {
      const result = envSchema.parse({
        HR_WEBHOOK_SECRET: 'test',
        SHIPPING_DRIVER: 'none',
        RETENTION_DAYS_SHIPPED: '30',
      });
      expect(result.RETENTION_DAYS_SHIPPED).toBe(30);
    });

    it('should accept positive RETENTION_DAYS_UNSHIPPED', () => {
      const result = envSchema.parse({
        HR_WEBHOOK_SECRET: 'test',
        SHIPPING_DRIVER: 'none',
        RETENTION_DAYS_UNSHIPPED: '90',
      });
      expect(result.RETENTION_DAYS_UNSHIPPED).toBe(90);
    });

    it('should reject zero RETENTION_DAYS_SHIPPED', () => {
      expect(() => {
        envSchema.parse({
          HR_WEBHOOK_SECRET: 'test',
          SHIPPING_DRIVER: 'none',
          RETENTION_DAYS_SHIPPED: '0',
        });
      }).toThrow(/must be a positive integer/);
    });

    it('should reject zero RETENTION_DAYS_UNSHIPPED', () => {
      expect(() => {
        envSchema.parse({
          HR_WEBHOOK_SECRET: 'test',
          SHIPPING_DRIVER: 'none',
          RETENTION_DAYS_UNSHIPPED: '0',
        });
      }).toThrow(/must be a positive integer/);
    });

    it('should reject negative RETENTION_DAYS_SHIPPED', () => {
      expect(() => {
        envSchema.parse({
          HR_WEBHOOK_SECRET: 'test',
          SHIPPING_DRIVER: 'none',
          RETENTION_DAYS_SHIPPED: '-1',
        });
      }).toThrow(/must be a positive integer/);
    });

    it('should reject negative RETENTION_DAYS_UNSHIPPED', () => {
      expect(() => {
        envSchema.parse({
          HR_WEBHOOK_SECRET: 'test',
          SHIPPING_DRIVER: 'none',
          RETENTION_DAYS_UNSHIPPED: '-5',
        });
      }).toThrow(/must be a positive integer/);
    });

    it('should accept large value for effective infinite retention', () => {
      const result = envSchema.parse({
        HR_WEBHOOK_SECRET: 'test',
        SHIPPING_DRIVER: 'none',
        RETENTION_DAYS_SHIPPED: '36500',
      });
      expect(result.RETENTION_DAYS_SHIPPED).toBe(36500);
    });
  });

  describe('full valid configurations', () => {
    it('accepts Learning HTTP delivery configuration', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'false',
        SHIPPING_DRIVER: 'none',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      });

      expect(result.LEARNING_API_URL).toBe('https://learning.example.test/api');
      expect(result.LEARNING_API_TOKEN).toBe('learning-token');
    });

    it('should validate a full configuration with HMAC_VERIFY=false and shipping disabled', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'false',
        PORT: '3000',
        NODE_ENV: 'development',
        SHIPPING_DRIVER: 'none',
      });

      expect(result.HMAC_VERIFY).toBe('false');
      expect(result.HR_WEBHOOK_SECRET).toBeUndefined();
      expect(result.PORT).toBe(3000);
      expect(result.NODE_ENV).toBe('development');
      expect(result.SHIPPING_DRIVER).toBe('none');
    });

    it('should validate a full configuration with shipping enabled', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        HR_WEBHOOK_SECRET: 'secret-key-12345',
        PORT: '8080',
        NODE_ENV: 'production',
        MOCK_OUTBOUND: 'true',
        SHIPPING_DRIVER: 'mcp_rpc',
        SHIPPING_URL: 'https://core.example.com/rpc',
        RETENTION_DAYS_SHIPPED: '14',
        RETENTION_DAYS_UNSHIPPED: '60',
      });

      expect(result.HMAC_VERIFY).toBe('true');
      expect(result.HR_WEBHOOK_SECRET).toBe('secret-key-12345');
      expect(result.PORT).toBe(8080);
      expect(result.NODE_ENV).toBe('production');
      expect(result.SHIPPING_DRIVER).toBe('mcp_rpc');
      expect(result.SHIPPING_URL).toBe('https://core.example.com/rpc');
      expect(result.RETENTION_DAYS_SHIPPED).toBe(14);
      expect(result.RETENTION_DAYS_UNSHIPPED).toBe(60);
    });
  });

  describe('error handling and validation logic', () => {
    it('should throw ZodError when HMAC_VERIFY is true and secret is missing', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow();
    });

    it('should throw when PORT is not an integer', () => {
      expect(() => {
        envSchema.parse({ PORT: 'abc', HR_WEBHOOK_SECRET: 'test', SHIPPING_URL: 'http://localhost:3000' });
      }).toThrow(/PORT must be a positive integer between 1 and 65535/);
    });

    it('should throw when SHIPPING_DRIVER=mcp_rpc and SHIPPING_URL is missing', () => {
      expect(() => {
        envSchema.parse({ HR_WEBHOOK_SECRET: 'test', SHIPPING_DRIVER: 'mcp_rpc', SHIPPING_URL: '' });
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
    expect(config).toHaveProperty('hrWebhookSecret');
    expect(config).toHaveProperty('port');
    expect(config).toHaveProperty('nodeEnv');
    expect(config).toHaveProperty('shippingDriver');
  });

  it('should expose validated per-system configuration', async () => {
    const { config } = await import('./env.js');
    expect(config).toHaveProperty('systemConfigs');
  });

  it('should have correct types for config properties', async () => {
    const { config } = await import('./env.js');
    expect(typeof config.hmacVerify).toBe('string');
    expect(typeof config.port).toBe('number');
    expect(typeof config.nodeEnv).toBe('string');
    expect(typeof config.shippingDriver).toBe('string');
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

  it('should NOT have coreMcpUrl property', async () => {
    const { config } = await import('./env.js');
    expect(config).not.toHaveProperty('coreMcpUrl');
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
        path: ['HR_WEBHOOK_SECRET'],
        fatal: false,
      },
    ]);
    const result = formatValidationError(error);
    expect(result).toBe('PORT: Invalid port; HR_WEBHOOK_SECRET: Secret required');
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

