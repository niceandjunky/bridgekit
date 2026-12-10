// SPDX-License-Identifier: Apache-2.0
import {
  createDatabaseAdapter,
} from '@niceandjunky/bridgekit-baseline';
import type {
  DatabaseAdapterSession,
  DatabaseSystemConnection,
  SystemConnections,
} from '@niceandjunky/bridgekit-engine';

export async function withSystemDatabaseSessions<Result>(
  connections: SystemConnections,
  supplied: Readonly<Record<string, DatabaseAdapterSession>> | undefined,
  operation: (
    sessions: Readonly<Record<string, DatabaseAdapterSession>>,
  ) => Promise<Result>,
): Promise<Result> {
  if (supplied !== undefined) return operation(supplied);

  const sessions: Record<string, DatabaseAdapterSession> = {};
  try {
    for (const [system, connection] of Object.entries(connections)) {
      if (connection.type === 'api') continue;
      sessions[system] = await createDatabaseAdapter(connection);
      await sessions[system]!.health();
    }
    return await operation(sessions);
  } finally {
    await closeSystemDatabaseSessions(sessions);
  }
}

export function requireSystemDatabaseSession(
  sessions: Readonly<Record<string, DatabaseAdapterSession>>,
  system: string,
  connection: DatabaseSystemConnection,
): DatabaseAdapterSession {
  const session = sessions[system];
  if (session === undefined) {
    throw new Error(
      `System ${system} requires a Database Session for ${connection.type}`,
    );
  }
  return session;
}

async function closeSystemDatabaseSessions(
  sessions: Readonly<Record<string, DatabaseAdapterSession>>,
): Promise<void> {
  await Promise.all(
    Object.values(sessions).map((session) => session.close()),
  );
}
