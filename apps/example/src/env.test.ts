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
        HR_CONNECTION_TYPE: configuredType,
        HR_CONNECTION_STRING:
          `${configuredType}://bridgekit:secret@database.example.test:5432/hr`,
        HR_TLS_ENABLED: 'true',
        HR_TLS_REJECT_UNAUTHORIZED: 'true',
        HR_TLS_CA_FILE: '/run/secrets/hr-ca.pem',
        HR_TLS_CERT_FILE: '/run/secrets/hr-cert.pem',
        HR_TLS_KEY_FILE: '/run/secrets/hr-key.pem',
        HR_TLS_SERVER_NAME: 'database.example.test',
        HR_POOL_MAX_CONNECTIONS: '8',
        HR_POOL_ACQUISITION_TIMEOUT_MS: '7000',
        HR_POOL_IDLE_TIMEOUT_MS: '45000',
      }, bridgekitSystemRegistry);

      expect(systems.hr).toEqual({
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
