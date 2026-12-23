// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { envSchema, validateSystemConfigs } from './env.js';
import { bridgekitSystemRegistry } from './systems/contribution.js';

describe('Example environment defaults', () => {
  it('uses Mock Outbound Mode for default development configuration', () => {
    expect(envSchema.parse({ HMAC_VERIFY: 'false' }).MOCK_OUTBOUND).toBe('true');
  });

  it.each([
    ['mysql', 'mysql'],
    ['mariadb', 'mariadb'],
    ['postgres', 'postgres'],
    ['postgresql', 'postgres'],
  ] as const)(
    'validates %s external database configuration with TLS and pool policy',
    (configuredType, expectedType) => {
      const systems = validateSystemConfigs({
        APP_CONNECTION_TYPE: 'sqlite',
        APP_CONNECTION_STRING: ':memory:',
        LEARNING_CONNECTION_TYPE: configuredType,
        LEARNING_CONNECTION_STRING:
          `${configuredType}://bridgekit:secret@database.example.test:5432/hr`,
        LEARNING_TLS_ENABLED: 'true',
        LEARNING_TLS_REJECT_UNAUTHORIZED: 'true',
        LEARNING_TLS_CA_FILE: '/run/secrets/hr-ca.pem',
        LEARNING_TLS_CERT_FILE: '/run/secrets/hr-cert.pem',
        LEARNING_TLS_KEY_FILE: '/run/secrets/hr-key.pem',
        LEARNING_TLS_SERVER_NAME: 'database.example.test',
        LEARNING_POOL_MAX_CONNECTIONS: '8',
        LEARNING_POOL_ACQUISITION_TIMEOUT_MS: '7000',
        LEARNING_POOL_IDLE_TIMEOUT_MS: '45000',
      }, bridgekitSystemRegistry);

      expect(systems.learning).toEqual({
        type: expectedType,
        connectionString:
          `${configuredType}://bridgekit:secret@database.example.test:5432/hr`,
        tls: {
          enabled: true,
          rejectUnauthorized: true,
          caFile: '/run/secrets/hr-ca.pem',
          certFile: '/run/secrets/hr-cert.pem',
          keyFile: '/run/secrets/hr-key.pem',
          serverName: 'database.example.test',
        },
        pool: {
          maxConnections: 8,
          acquisitionTimeoutMs: 7000,
          idleTimeoutMs: 45000,
        },
      });
    },
  );
});

describe('HR source selection', () => {
  it('normalizes a trimmed SQLite selector and resolves its path from cwd', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: ' SQLite ',
      HR_CONNECTION_STRING: ' .data/hr.sqlite ',
    }, bridgekitSystemRegistry);

    expect(systems.hr).toEqual({
      type: 'sqlite',
      connectionString: `${process.cwd()}/.data/hr.sqlite`,
    });
  });

  it('leaves a blank HR selector unconfigured without inferring a branch', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: '   ',
      HR_API_URL: 'https://core.example.test/api/v2',
      HR_API_TOKEN: 'secret',
    }, bridgekitSystemRegistry);

    expect(systems.hr).toBeUndefined();
  });

  it('maps API selection to a normalized authentication-neutral connection', () => {
    const systems = validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: ' API ',
      HR_API_URL:
        ' https://core.example.test/api/v2///?mode=staff ',
      HR_API_TOKEN: ' fixture-secret ',
    }, bridgekitSystemRegistry);

    expect(systems.hr).toEqual({
      type: 'api',
      apiUrl: 'https://core.example.test/api/v2?mode=staff',
      apiToken: 'fixture-secret',
    });
    expect(JSON.stringify(systems.hr)).toContain('fixture-secret');
  });

  it.each([
    ['postgres', 'HR_CONNECTION_TYPE must be one of sqlite or api'],
    ['mysql', 'HR_CONNECTION_TYPE must be one of sqlite or api'],
  ])('rejects unsupported HR selector %s', (selector, message) => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: selector,
      HR_CONNECTION_STRING: 'hr.sqlite',
    }, bridgekitSystemRegistry)).toThrow(message);
  });

  it('rejects API variables on the SQLite HR branch', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'sqlite',
      HR_CONNECTION_STRING: 'hr.sqlite',
      HR_API_TOKEN: 'inactive-secret',
    }, bridgekitSystemRegistry)).toThrow(
      'HR_API_TOKEN must be empty for sqlite system hr',
    );
  });

  it('rejects database variables on the API HR branch', () => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'api',
      HR_API_URL: 'https://core.example.test/api/v2',
      HR_API_TOKEN: 'fixture-secret',
      HR_CONNECTION_STRING: 'hr.sqlite',
    }, bridgekitSystemRegistry)).toThrow(
      'HR_CONNECTION_STRING must be empty for api system hr',
    );
  });

  it.each([
    'file:///tmp/core',
    'https:///missing-host',
    'mailto:operator@example.test',
  ])('rejects invalid Core endpoint %s', (apiUrl) => {
    expect(() => validateSystemConfigs({
      APP_CONNECTION_TYPE: 'sqlite',
      APP_CONNECTION_STRING: ':memory:',
      HR_CONNECTION_TYPE: 'api',
      HR_API_URL: apiUrl,
      HR_API_TOKEN: 'fixture-secret',
    }, bridgekitSystemRegistry)).toThrow(
      'HR_API_URL must be a valid HTTP(S) URL with a hostname',
    );
  });
});
