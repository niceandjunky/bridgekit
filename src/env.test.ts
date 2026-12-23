// SPDX-License-Identifier: Apache-2.0
import path from 'node:path';
import { existsSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  envSchema,
  formatValidationError,
  validateSystemConfigs as validateInjectedSystemConfigs,
} from './env.js';

const systemRegistry = {
  app: { enabled: true },
  hr: { enabled: true },
  learning: { enabled: true },
  crm: { enabled: false },
} as const;

function validateSystemConfigs(
  environment: Readonly<Record<string, string | undefined>>,
) {
  return validateInjectedSystemConfigs(environment, systemRegistry);
}

describe('per-system environment configuration', () => {
  it('requires an SQLite APP system connection and resolves its relative path', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: './data/app.db',
    });

    expect(systems.app).toEqual({
      type: 'sqlite',
      connectionString: path.resolve('./data/app.db'),
    });
  });

  it('requires both APP connection variables', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_STRING: './data/app.db',
    })).toThrow('APP_CONNECTION_TYPE is required');
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
    })).toThrow('APP_CONNECTION_STRING is required for sqlite system app');
  });

  it('normalizes a remote APP database and structured policies', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'postgresql',
      APP_CONNECTION_STRING:
        'postgresql://bridgekit:encoded%40secret@example.test:5432/bridgekit',
      APP_TLS_ENABLED: 'true',
      APP_TLS_REJECT_UNAUTHORIZED: 'true',
      APP_TLS_CA_FILE: '/run/secrets/app-ca.pem',
      APP_TLS_CERT_FILE: '/run/secrets/app-cert.pem',
      APP_TLS_KEY_FILE: '/run/secrets/app-key.pem',
      APP_TLS_SERVER_NAME: 'database.example.test',
      APP_POOL_MAX_CONNECTIONS: '8',
      APP_POOL_ACQUISITION_TIMEOUT_MS: '7500',
      APP_POOL_IDLE_TIMEOUT_MS: '45000',
    });

    expect(systems.app).toEqual({
      type: 'postgres',
      connectionString:
        'postgresql://bridgekit:encoded%40secret@example.test:5432/bridgekit',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
        caFile: '/run/secrets/app-ca.pem',
        certFile: '/run/secrets/app-cert.pem',
        keyFile: '/run/secrets/app-key.pem',
        serverName: 'database.example.test',
      },
      pool: {
        maxConnections: 8,
        acquisitionTimeoutMs: 7500,
        idleTimeoutMs: 45000,
      },
    });
  });

  it('rejects APP API and legacy database variables without aliases', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'api',
      APP_CONNECTION_STRING: './data/app.db',
    })).toThrow(
      'APP_CONNECTION_TYPE must select a database; APP and external api connections use separate configuration',
    );
    expect(() => validateSystemConfigs({
      APP_DB_DRIVER: 'sqlite',
      APP_DB_CONNECTION: './data/app.db',
    })).toThrow('APP_CONNECTION_TYPE is required');
  });

  it('allows external systems to be omitted at startup', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: './data/app.db',
    });

    expect(Object.keys(systems)).toEqual(['app']);
  });

  it('validates the SQLite external branch without creating its file', () => {
    const externalPath = path.resolve(
      '.test-artifacts',
      'missing-external-system.sqlite',
    );
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      LEARNING_CONNECTION_TYPE: 'sqlite',
      LEARNING_CONNECTION_STRING: externalPath,
    });

    expect(systems.learning).toEqual({
      type: 'sqlite',
      connectionString: externalPath,
    });
    expect(existsSync(externalPath)).toBe(false);
  });

  it('normalizes remote external database configuration', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      LEARNING_CONNECTION_TYPE: 'postgresql',
      LEARNING_CONNECTION_STRING:
        'postgresql://bridgekit:encoded%40secret@hr.example.test:5432/hr',
      LEARNING_TLS_ENABLED: 'true',
      LEARNING_POOL_MAX_CONNECTIONS: '4',
    });

    expect(systems.learning).toEqual({
      type: 'postgres',
      connectionString:
        'postgresql://bridgekit:encoded%40secret@hr.example.test:5432/hr',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 4,
        acquisitionTimeoutMs: 5000,
        idleTimeoutMs: 30000,
      },
    });
  });

  it('rejects conflicting and malformed remote database policy variables', () => {
    const baseEnvironment = {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      LEARNING_CONNECTION_TYPE: 'mysql',
      LEARNING_CONNECTION_STRING:
        'mysql://bridgekit:secret@hr.example.test:3306/hr',
    };

    expect(() => validateSystemConfigs({
      ...baseEnvironment,
      LEARNING_API_URL: 'https://hr.example.test/api',
    })).toThrow(
      'LEARNING_API_URL must be empty for mysql system learning',
    );
    expect(() => validateSystemConfigs({
      ...baseEnvironment,
      LEARNING_TLS_ENABLED: 'sometimes',
    })).toThrow('LEARNING_TLS_ENABLED must be true or false');
    expect(() => validateSystemConfigs({
      ...baseEnvironment,
      LEARNING_POOL_MAX_CONNECTIONS: '0',
    })).toThrow('LEARNING_POOL_MAX_CONNECTIONS must be a positive integer');
  });

  it('requires SQLite systems to leave API configuration empty', () => {
    const baseEnvironment = {
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'sqlite',
      HR_CONNECTION_STRING: ':memory:',
    };

    expect(() => validateSystemConfigs({
      ...baseEnvironment,
      HR_API_URL: 'https://hr.example.test/api',
    })).toThrow('HR_API_URL must be empty for sqlite system hr');
    expect(() => validateSystemConfigs({
      ...baseEnvironment,
      HR_API_TOKEN: 'hr-token',
    })).toThrow('HR_API_TOKEN must be empty for sqlite system hr');
    expect(() => validateSystemConfigs({
      ...baseEnvironment,
      HR_TLS_ENABLED: 'true',
    })).toThrow('HR_TLS_ENABLED must be empty for sqlite system hr');
  });

  it('validates only the selected API branch for an external system', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      LEARNING_CONNECTION_TYPE: 'api',
      LEARNING_API_URL: 'https://learning.example.test/api',
      LEARNING_API_TOKEN: 'learning-token',
    });

    expect(systems.learning).toEqual({
      type: 'api',
      apiUrl: 'https://learning.example.test/api',
      apiToken: 'learning-token',
    });
    expect(systems.learning).not.toHaveProperty('connectionString');
  });

  it('requires API systems to leave SQLite configuration empty', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      LEARNING_CONNECTION_TYPE: 'api',
      LEARNING_API_URL: 'https://learning.example.test/api',
      LEARNING_API_TOKEN: 'learning-token',
      LEARNING_CONNECTION_STRING: ':memory:',
    })).toThrow('LEARNING_CONNECTION_STRING must be empty for api system learning');
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      LEARNING_CONNECTION_TYPE: 'api',
      LEARNING_API_URL: 'https://learning.example.test/api',
      LEARNING_API_TOKEN: 'learning-token',
      LEARNING_POOL_MAX_CONNECTIONS: '4',
    })).toThrow(
      'LEARNING_POOL_MAX_CONNECTIONS must be empty for api system learning',
    );
  });

  it('requires API system authentication', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'api',
      HR_API_URL: 'https://hr.example.test/api',
    })).toThrow('HR_API_TOKEN is required for api system hr');
  });

  it('rejects invalid and incomplete external connection branches', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'oracle',
    })).toThrow(
      'HR_CONNECTION_TYPE must be one of sqlite or api',
    );
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'sqlite',
    })).toThrow('HR_CONNECTION_STRING is required for sqlite system hr');
  });

  it('does not configure disabled or legacy external entries', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      CRM_CONNECTION_TYPE: 'sqlite',
      CRM_CONNECTION_STRING: ':memory:',
      HR_DB_CONNECTION: 'postgresql://hr.example.test/bridge',
    });

    expect(systems).not.toHaveProperty('crm');
    expect(systems).not.toHaveProperty('hr');
  });

  it('does not validate removed system polling settings', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'api',
      HR_API_URL: 'https://hr.example.test/api',
      HR_API_TOKEN: 'hr-token',
      HR_POLL_INTERVAL_MINUTES: '0',
    });

    expect(systems.hr).toEqual({
      type: 'api',
      apiUrl: 'https://hr.example.test/api',
      apiToken: 'hr-token',
    });
  });
});

describe('env schema', () => {
  it('validates separate processing and delivery attempt caps', () => {
    expect(envSchema.parse({ HMAC_VERIFY: 'false' })).toMatchObject({
      TRIGGER_PROCESSING_MAX_ATTEMPTS: 3,
      ACTION_DELIVERY_MAX_ATTEMPTS: 3,
    });
    expect(envSchema.parse({
      HMAC_VERIFY: 'false',
      TRIGGER_PROCESSING_MAX_ATTEMPTS: '3',
      ACTION_DELIVERY_MAX_ATTEMPTS: '8',
    })).toMatchObject({
      TRIGGER_PROCESSING_MAX_ATTEMPTS: 3,
      ACTION_DELIVERY_MAX_ATTEMPTS: 8,
    });
    expect(() => envSchema.parse({
      HMAC_VERIFY: 'false',
      ACTION_DELIVERY_MAX_ATTEMPTS: '0',
    })).toThrow(/ACTION_DELIVERY_MAX_ATTEMPTS must be a positive integer/);
  });

  it('validates worker schedules in seconds', () => {
    expect(envSchema.parse({ HMAC_VERIFY: 'false' })).toMatchObject({
      PROCESSING_INTERVAL_SECONDS: 10,
      CLEANUP_INTERVAL_SECONDS: 3600,
    });
    expect(envSchema.parse({
      HMAC_VERIFY: 'false',
      PROCESSING_INTERVAL_SECONDS: '2',
      CLEANUP_INTERVAL_SECONDS: '600',
    })).toMatchObject({
      PROCESSING_INTERVAL_SECONDS: 2,
      CLEANUP_INTERVAL_SECONDS: 600,
    });
    expect(envSchema.parse({
      HMAC_VERIFY: 'false',
      PROCESSING_INTERVAL_MS: '2',
      CLEANUP_INTERVAL_MS: '600',
    })).toMatchObject({
      PROCESSING_INTERVAL_SECONDS: 10,
      CLEANUP_INTERVAL_SECONDS: 3600,
    });
    expect(() => envSchema.parse({
      HMAC_VERIFY: 'false',
      PROCESSING_INTERVAL_SECONDS: '0',
    })).toThrow(/PROCESSING_INTERVAL_SECONDS must be a positive integer/);
    expect(() => envSchema.parse({
      HMAC_VERIFY: 'false',
      CLEANUP_INTERVAL_SECONDS: '0',
    })).toThrow(/CLEANUP_INTERVAL_SECONDS must be a positive integer/);
  });

  it('applies one retention policy to authoritative APP records', () => {
    expect(envSchema.parse({ HMAC_VERIFY: 'false' }).RETENTION_DAYS).toBe(30);
    expect(envSchema.parse({
      HMAC_VERIFY: 'false',
      RETENTION_DAYS: '90',
    }).RETENTION_DAYS).toBe(90);
    expect(() => envSchema.parse({
      HMAC_VERIFY: 'false',
      RETENTION_DAYS: '0',
    })).toThrow(/RETENTION_DAYS must be a positive integer/);
  });

  describe('defaults', () => {
    it('should apply default HMAC_VERIFY=true when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test' });
      expect(result.HMAC_VERIFY).toBe('true');
    });

    it('should apply default PORT=3000 when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(3000);
    });

    it('should apply default NODE_ENV=development when not set', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should leave HR_WEBHOOK_SECRET undefined when not set and HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.HR_WEBHOOK_SECRET).toBeUndefined();
    });

  });

  describe('HMAC_VERIFY validation', () => {
    it('should accept HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.HMAC_VERIFY).toBe('false');
    });

    describe('Learning HTTP validation', () => {
      it('allows inactive API variables to remain blank', () => {
        expect(envSchema.parse({
          HMAC_VERIFY: 'false',
          LEARNING_API_URL: '',
          LEARNING_API_TOKEN: '',
        })).toMatchObject({
          LEARNING_API_URL: '',
          LEARNING_API_TOKEN: '',
        });
      });

      it('defers selected external branch validation to system configuration', () => {
        expect(envSchema.parse({
          HMAC_VERIFY: 'false',
          NODE_ENV: 'production',
          MOCK_OUTBOUND: 'false',
        })).toMatchObject({
          NODE_ENV: 'production',
          MOCK_OUTBOUND: 'false',
        });
      });

      it('allows production mock mode without Learning credentials', () => {
        expect(() => envSchema.parse({
          HMAC_VERIFY: 'false',
          NODE_ENV: 'production',
          MOCK_OUTBOUND: 'true',
        })).not.toThrow();
      });
    });

    it('should accept HMAC_VERIFY=true with secret', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        HR_WEBHOOK_SECRET: 'test-secret',
      });
      expect(result.HMAC_VERIFY).toBe('true');
    });

    it('should reject invalid HMAC_VERIFY values', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'maybe' });
      }).toThrow();
    });
  });

  describe('HR_WEBHOOK_SECRET validation', () => {
    it('should allow undefined when HMAC_VERIFY=false', () => {
      const result = envSchema.parse({ HMAC_VERIFY: 'false' });
      expect(result.HR_WEBHOOK_SECRET).toBeUndefined();
    });

    it('should require value when HMAC_VERIFY=true', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true' });
      }).toThrow(/HR_WEBHOOK_SECRET is required when HMAC_VERIFY is true/);
    });

    it('should require non-empty string when HMAC_VERIFY=true', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        HR_WEBHOOK_SECRET: 'my-secret-key',
      });
      expect(result.HR_WEBHOOK_SECRET).toBe('my-secret-key');
    });

    it('should require HR_WEBHOOK_SECRET with empty string when HMAC_VERIFY=true', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true', HR_WEBHOOK_SECRET: '' });
      }).toThrow(/HR_WEBHOOK_SECRET is required when HMAC_VERIFY is true/);
    });
  });

  describe('PORT validation', () => {
    it('should coerce PORT string to number', () => {
      const result = envSchema.parse({ PORT: '8080', HR_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(8080);
      expect(typeof result.PORT).toBe('number');
    });

    it('should reject PORT = 0', () => {
      expect(() => {
        envSchema.parse({ PORT: '0', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should reject negative PORT', () => {
      expect(() => {
        envSchema.parse({ PORT: '-1', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should accept PORT > 0', () => {
      const result = envSchema.parse({ PORT: '5000', HR_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(5000);
    });

    it('should use default PORT=3000 when not provided', () => {
      const result = envSchema.parse({ HR_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(3000);
    });

    it('should reject PORT > 65535', () => {
      expect(() => {
        envSchema.parse({ PORT: '65536', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should accept PORT at upper boundary 65535', () => {
      const result = envSchema.parse({ PORT: '65535', HR_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(65535);
    });

    it('should accept PORT at lower boundary 1', () => {
      const result = envSchema.parse({ PORT: '1', HR_WEBHOOK_SECRET: 'test' });
      expect(result.PORT).toBe(1);
    });

    it('should fail validation with non-numeric PORT string', () => {
      expect(() => {
        envSchema.parse({ PORT: 'not-a-number', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });

    it('should fail validation with float PORT string', () => {
      expect(() => {
        envSchema.parse({ PORT: '3000.5', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });
  });

  describe('NODE_ENV validation', () => {
    it('should accept development', () => {
      const result = envSchema.parse({ NODE_ENV: 'development', HR_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('development');
    });

    it('should accept production', () => {
      const result = envSchema.parse({
        NODE_ENV: 'production',
        MOCK_OUTBOUND: 'true',
        HR_WEBHOOK_SECRET: 'test',
      });
      expect(result.NODE_ENV).toBe('production');
    });

    it('should accept test', () => {
      const result = envSchema.parse({ NODE_ENV: 'test', HR_WEBHOOK_SECRET: 'test' });
      expect(result.NODE_ENV).toBe('test');
    });

    it('should reject invalid NODE_ENV', () => {
      expect(() => {
        envSchema.parse({ NODE_ENV: 'staging', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow();
    });
  });

  describe('full valid configurations', () => {
    it('accepts Learning HTTP delivery configuration', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'false',
        LEARNING_API_URL: 'https://learning.example.test/api',
        LEARNING_API_TOKEN: 'learning-token',
      });

      expect(result.LEARNING_API_URL).toBe('https://learning.example.test/api');
      expect(result.LEARNING_API_TOKEN).toBe('learning-token');
    });

    it('should validate a full configuration', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'false',
        PORT: '3000',
        NODE_ENV: 'development',
        RETENTION_DAYS: '90',
      });

      expect(result.HMAC_VERIFY).toBe('false');
      expect(result.HR_WEBHOOK_SECRET).toBeUndefined();
      expect(result.PORT).toBe(3000);
      expect(result.NODE_ENV).toBe('development');
      expect(result.RETENTION_DAYS).toBe(90);
    });

    it('should validate production mock mode', () => {
      const result = envSchema.parse({
        HMAC_VERIFY: 'true',
        HR_WEBHOOK_SECRET: 'secret-key-12345',
        PORT: '8080',
        NODE_ENV: 'production',
        MOCK_OUTBOUND: 'true',
      });

      expect(result.HMAC_VERIFY).toBe('true');
      expect(result.HR_WEBHOOK_SECRET).toBe('secret-key-12345');
      expect(result.PORT).toBe(8080);
      expect(result.NODE_ENV).toBe('production');
    });
  });

  describe('error handling and validation logic', () => {
    it('should throw ZodError when HMAC_VERIFY is true and secret is missing', () => {
      expect(() => {
        envSchema.parse({ HMAC_VERIFY: 'true' });
      }).toThrow();
    });

    it('should throw when PORT is not an integer', () => {
      expect(() => {
        envSchema.parse({ PORT: 'abc', HR_WEBHOOK_SECRET: 'test' });
      }).toThrow(/PORT must be a positive integer between 1 and 65535/);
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
    expect(config).toHaveProperty('retentionDays');
    expect(config).not.toHaveProperty('shippingDriver');
    expect(config).not.toHaveProperty('actionOverrideToken');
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
    expect(typeof config.retentionDays).toBe('number');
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
      },
      {
        code: z.ZodIssueCode.custom,
        message: 'Secret required',
        path: ['HR_WEBHOOK_SECRET'],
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

