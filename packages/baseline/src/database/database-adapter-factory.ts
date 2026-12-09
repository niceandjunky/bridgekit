// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSystemConnection } from '@niceandjunky/bridgekit-engine';
import type { DatabaseSession } from './database-session.js';
import { MysqlDatabaseAdapter } from './mysql-database-adapter.js';
import { PostgresDatabaseAdapter } from './postgres-database-adapter.js';
import { SqliteDatabaseAdapter } from './sqlite-database-adapter.js';

export async function createDatabaseAdapter(
  connection: DatabaseSystemConnection,
): Promise<DatabaseSession> {
  switch (connection.type) {
    case 'sqlite':
      return new SqliteDatabaseAdapter(connection);
    case 'mysql':
    case 'mariadb':
      return MysqlDatabaseAdapter.create(connection);
    case 'postgres':
      return PostgresDatabaseAdapter.create(connection);
  }
}
