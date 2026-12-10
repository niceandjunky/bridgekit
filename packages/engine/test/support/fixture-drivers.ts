// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import type {
  ActionDeliveryDriver,
  DeliveryOutcome,
  DeliveryRequest,
} from '../../src/contracts/action-delivery-driver.js';
import type { HostContributionInput } from '../../src/contracts/host-contribution.js';

interface FixtureApiDriverOptions {
  baseUrl: string;
  token?: string;
  authentication?: {
    authenticate(
      request: RequestInit,
    ): Promise<RequestInit> | RequestInit;
  };
  mockOutbound?: boolean;
}

export class FixtureApiDriver implements ActionDeliveryDriver {
  public constructor(private readonly options: FixtureApiDriverOptions) {}

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    const operationFailure = unsupportedOperation(request.operation);
    if (operationFailure !== undefined) return operationFailure;
    if (
      request.operation !== 'destination.createProfile' &&
      request.targetId === undefined
    ) {
      return {
        status: 'terminal_failure',
        message: 'Fixture target identifier is required',
      };
    }
    if (this.options.mockOutbound === true) {
      return {
        status: 'success',
        ...(request.operation === 'destination.createProfile'
          ? { externalId: `mock-${request.idempotencyKey}` }
          : {}),
        transportMetadata: {
          body: {
            id: request.operation === 'destination.createProfile'
              ? `mock-${request.idempotencyKey}`
              : request.targetId,
            mock: true,
          },
        },
      };
    }
    const path = request.operation === 'destination.createProfile'
      ? '/profiles'
      : `/profiles/${encodeURIComponent(request.targetId ?? '')}`;
    const init: RequestInit = {
      method: request.operation === 'destination.createProfile'
        ? 'POST'
        : 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': request.idempotencyKey,
        ...(this.options.token === undefined
          ? {}
          : { Authorization: `Bearer ${this.options.token}` }),
      },
      body: JSON.stringify(
        request.operation === 'destination.deactivateProfile'
          ? { active: false }
          : request.payload,
      ),
    };
    const authenticated = this.options.authentication === undefined
      ? init
      : await this.options.authentication.authenticate(init);
    try {
      const response = await fetch(
        `${this.options.baseUrl.replace(/\/+$/, '')}${path}`,
        authenticated,
      );
      const text = await response.text();
      let body: unknown = text.length === 0 ? null : text;
      try {
        body = text.length === 0 ? null : JSON.parse(text);
      } catch {
        // Keep non-JSON fixture responses intact.
      }
      const transportMetadata = {
        httpStatus: response.status,
        body,
      };
      if (
        response.ok ||
        (request.operation === 'destination.deactivateProfile' &&
          response.status === 404)
      ) {
        const externalId = readExternalId(body);
        return {
          status: 'success',
          ...(externalId === undefined ? {} : { externalId }),
          transportMetadata,
        };
      }
      const retryAfter = response.headers.get('Retry-After');
      return {
        status: response.status === 408 ||
          response.status === 429 ||
          response.status >= 500
          ? 'retryable_failure'
          : 'terminal_failure',
        message: `target responded with HTTP ${response.status}`,
        ...(retryAfter === null
          ? {}
          : {
              retryHint: {
                retryAfterMs: Number(retryAfter) * 1000,
              },
            }),
        transportMetadata,
      };
    } catch (error) {
      return {
        status: 'retryable_failure',
        ambiguous: true,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }
}

class FixtureSqliteDriver implements ActionDeliveryDriver {
  public constructor(private readonly connectionString: string) {}

  public async deliver(request: DeliveryRequest): Promise<DeliveryOutcome> {
    const unsupported = unsupportedOperation(request.operation);
    if (unsupported !== undefined) return unsupported;
    if (
      request.operation !== 'destination.createProfile' &&
      request.targetId === undefined
    ) {
      return {
        status: 'terminal_failure',
        message: 'Fixture target identifier is required',
      };
    }
    const database = new Database(this.connectionString);
    try {
      if (request.operation === 'destination.createProfile') {
        const payload = request.payload as {
          recordKey?: string;
          firstName: string;
          lastName: string;
          email: string;
          department?: string;
          startDate?: string;
          managerId?: string;
        };
        const result = database.prepare(`
          INSERT INTO profiles (
            recordKey, firstName, lastName, email,
            department, startDate, managerId
          ) VALUES (
            @recordKey, @firstName, @lastName, @email,
            @department, @startDate, @managerId
          )
        `).run({
          recordKey: payload.recordKey ?? null,
          firstName: payload.firstName,
          lastName: payload.lastName,
          email: payload.email,
          department: payload.department ?? null,
          startDate: payload.startDate ?? null,
          managerId: payload.managerId ?? null,
        });
        return {
          status: 'success',
          externalId: String(result.lastInsertRowid),
          transportMetadata: {
            transport: 'sqlite',
            changes: result.changes,
          },
        };
      }
      if (request.operation === 'destination.deactivateProfile') {
        const result = database.prepare(`
          UPDATE profiles SET active = 0 WHERE id = ?
        `).run(request.targetId);
        return {
          status: 'success',
          transportMetadata: {
            transport: 'sqlite',
            changes: result.changes,
          },
        };
      }
      const payload = request.payload as Record<string, unknown>;
      const assignments = Object.entries(payload)
        .filter(([, value]) => value !== undefined)
        .map(([column]) => `${column} = @${column}`);
      const result = database.prepare(`
        UPDATE profiles
        SET ${assignments.join(', ')}
        WHERE id = @targetId
      `).run({ ...payload, targetId: request.targetId });
      return result.changes === 0
        ? {
            status: 'terminal_failure',
            message: `Fixture target ${request.targetId} does not exist`,
          }
        : {
            status: 'success',
            transportMetadata: {
              transport: 'sqlite',
              changes: result.changes,
            },
          };
    } catch (error) {
      return {
        status: 'terminal_failure',
        message: error instanceof Error ? error.message : String(error),
      };
    } finally {
      database.close();
    }
  }
}

export const fixtureDriverContributions =
  [
    {
      name: 'fixture-api',
      system: 'destination',
      connectionType: 'api',
      requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
      factory: ({ connection, mockOutbound }) => {
        if (connection.type !== 'api') {
          throw new Error('Fixture API Driver requires an api connection');
        }
        return new FixtureApiDriver({
          baseUrl: connection.apiUrl,
          token: connection.apiToken,
          mockOutbound,
        });
      },
    },
    {
      name: 'fixture-sqlite',
      system: 'destination',
      connectionType: 'sqlite',
      requiredRuntimeConfiguration: ['connectionString'],
      factory: ({ connection, databaseSession, mockOutbound }) => {
        if (connection.type !== 'sqlite') {
          throw new Error('Fixture SQLite Driver requires a sqlite connection');
        }
        if (!mockOutbound && databaseSession === undefined) {
          throw new Error('Fixture SQLite Driver requires a Database Session');
        }
        return new FixtureSqliteDriver(connection.connectionString);
      },
    },
  ] satisfies NonNullable<HostContributionInput['drivers']>;

const contribution = {
  drivers: fixtureDriverContributions,
} satisfies HostContributionInput;

export default contribution;

function unsupportedOperation(operation: string): DeliveryOutcome | undefined {
  if (
    operation === 'destination.createProfile' ||
    operation === 'destination.updateProfile' ||
    operation === 'destination.deactivateProfile'
  ) {
    return undefined;
  }
  return {
    status: 'terminal_failure',
    message: `Unsupported fixture operation ${operation}`,
  };
}

function readExternalId(body: unknown): string | undefined {
  if (
    typeof body === 'object' &&
    body !== null &&
    'id' in body &&
    (typeof body.id === 'string' || typeof body.id === 'number')
  ) {
    return String(body.id);
  }
  return undefined;
}
