// SPDX-License-Identifier: Apache-2.0
import type {
  DatabaseAdapterSession,
  DatabaseAdapterSessionFactory,
  SystemConnection,
  SystemConnectionAvailability,
} from './contracts/action-delivery-driver.js';

export interface ExternalSystemConnectionState {
  status: 'connected' | 'unavailable';
  connection?: unknown;
  databaseSession?: DatabaseAdapterSession;
  error?: string;
}

export interface InitializeExternalSystemConnectionsOptions {
  mockOutbound: boolean;
  sessionFactory?: DatabaseAdapterSessionFactory;
  sessionModule?: string;
  availability?: SystemConnectionAvailability;
}

export async function initializeExternalSystemConnections(
  systemConnections: Readonly<Record<string, SystemConnection>>,
  options: InitializeExternalSystemConnectionsOptions,
): Promise<Readonly<Record<string, ExternalSystemConnectionState>>> {
  const states: Record<string, ExternalSystemConnectionState> = {};
  for (const [name, configuration] of Object.entries(systemConnections)) {
    const previousAvailability = options.availability?.[name];
    if (previousAvailability?.status === 'unavailable') {
      states[name] = {
        status: 'unavailable',
        error: previousAvailability.error,
      };
      continue;
    }
    if (configuration.type === 'api') {
      states[name] = {
        status: 'connected',
        connection: configuration,
      };
      continue;
    }
    if (options.mockOutbound) {
      states[name] = { status: 'connected' };
      continue;
    }
    let databaseSession: DatabaseAdapterSession | undefined;
    try {
      databaseSession = await createDatabaseSession(
        configuration,
        options.sessionFactory,
        options.sessionModule,
      );
      const health = await databaseSession.health();
      if (
        health.healthy !== true
        || health.dialect !== configuration.type
      ) {
        throw new Error(
          `Database Adapter reported incompatible health for System ${name}`,
        );
      }
      states[name] = {
        status: 'connected',
        databaseSession,
      };
    } catch (error) {
      let detail = errorMessage(error);
      if (databaseSession !== undefined) {
        try {
          await databaseSession.close();
        } catch (closeError) {
          detail += `; close failed: ${errorMessage(closeError)}`;
        }
      }
      states[name] = {
        status: 'unavailable',
        error: detail,
      };
    }
  }
  return states;
}

export function externalSystemConnectionAvailability(
  connections: Readonly<Record<string, ExternalSystemConnectionState>>,
): SystemConnectionAvailability {
  return Object.fromEntries(
    Object.entries(connections).map(([name, state]) => [
      name,
      state.status === 'connected'
        ? { status: 'connected' as const }
        : {
            status: 'unavailable' as const,
            error: state.error ?? `System ${name} is unavailable`,
          },
    ]),
  );
}

export function externalDatabaseSessions(
  connections: Readonly<Record<string, ExternalSystemConnectionState>>,
): Readonly<Record<string, DatabaseAdapterSession>> {
  return Object.fromEntries(
    Object.entries(connections).flatMap(([name, state]) =>
      state.databaseSession === undefined
        ? []
        : [[name, state.databaseSession] as const]),
  );
}

export async function closeExternalSystemConnections(
  connections: Readonly<Record<string, ExternalSystemConnectionState>>,
): Promise<void> {
  const errors: unknown[] = [];
  for (const state of Object.values(connections)) {
    if (state.databaseSession === undefined) continue;
    try {
      await state.databaseSession.close();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) {
    throw new AggregateError(
      errors,
      'Failed to close all System Connections',
    );
  }
}

async function createDatabaseSession(
  connection: Exclude<SystemConnection, { type: 'api' }>,
  sessionFactory?: DatabaseAdapterSessionFactory,
  sessionModule?: string,
): Promise<DatabaseAdapterSession> {
  if (sessionFactory !== undefined) {
    return sessionFactory(connection);
  }
  if (sessionModule === undefined) {
    throw new Error(
      'Database System Connections require a Database Adapter factory or module',
    );
  }
  const module = await import(sessionModule) as {
    createDatabaseAdapter?: DatabaseAdapterSessionFactory;
  };
  if (typeof module.createDatabaseAdapter !== 'function') {
    throw new Error(
      `Database Session module ${sessionModule} does not export ` +
        'createDatabaseAdapter',
    );
  }
  return module.createDatabaseAdapter(connection);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
