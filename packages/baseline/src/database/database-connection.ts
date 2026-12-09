// SPDX-License-Identifier: Apache-2.0
import { readFile } from 'node:fs/promises';
import type {
  DatabaseTlsConfiguration,
  MariaDbSystemConnection,
  MysqlSystemConnection,
  PostgresSystemConnection,
} from '@niceandjunky/bridgekit-engine';
import { DatabaseAdapterError } from './database-session.js';

export interface ParsedRemoteConnection {
  host: string;
  port?: number;
  user: string;
  password: string;
  database: string;
}

export interface LoadedDatabaseTls {
  rejectUnauthorized: boolean;
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
  servername?: string;
}

export function parseRemoteConnection(
  connection:
    | MysqlSystemConnection
    | MariaDbSystemConnection
    | PostgresSystemConnection,
): ParsedRemoteConnection {
  let parsed: URL;
  try {
    parsed = new URL(connection.connectionString);
  } catch {
    throw new DatabaseAdapterError({
      kind: 'open',
      retryable: false,
      ambiguous: false,
      detail: 'Database connection configuration is invalid',
    });
  }
  return {
    host: parsed.hostname,
    ...(parsed.port ? { port: Number(parsed.port) } : {}),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)),
  };
}

export async function loadDatabaseTls(
  tls: DatabaseTlsConfiguration,
): Promise<LoadedDatabaseTls | undefined> {
  if (!tls.enabled) {
    return undefined;
  }
  try {
    const [ca, cert, key] = await Promise.all([
      tls.caFile ? readFile(tls.caFile) : undefined,
      tls.certFile ? readFile(tls.certFile) : undefined,
      tls.keyFile ? readFile(tls.keyFile) : undefined,
    ]);
    return {
      rejectUnauthorized: tls.rejectUnauthorized,
      ...(ca ? { ca } : {}),
      ...(cert ? { cert } : {}),
      ...(key ? { key } : {}),
      ...(tls.serverName ? { servername: tls.serverName } : {}),
    };
  } catch {
    throw new DatabaseAdapterError({
      kind: 'tls',
      retryable: false,
      ambiguous: false,
      detail: 'Could not load database TLS files',
    });
  }
}
