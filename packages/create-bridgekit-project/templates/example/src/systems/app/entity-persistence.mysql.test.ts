// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import {
  createEngine,
  defineEngineConfiguration,
  FastifyBreeRuntimeHost,
  type AsyncAppPersistenceSession,
} from '@niceandjunky/bridgekit-engine';
import {
  bridgekitSystemContribution,
} from '../contribution.js';

const builtContributionModule = new URL(
  '../../../dist/systems/contribution.js',
  import.meta.url,
);
const contributionModule = existsSync(builtContributionModule)
  ? builtContributionModule.href
  : new URL('../contribution.ts', import.meta.url).href;

describe.each(['mysql', 'mariadb'] as const)(
  '%s Client APP migrations',
  (driver) => {
    it('migrates the real Client contribution on a fresh database',
      async () => {
        const fixture = createMysqlSchemaFixture();
        const session: AsyncAppPersistenceSession = {
          dialect: driver,
          execute: fixture.execute,
          transaction: async (operation) => operation(session),
          health: async () => ({ dialect: driver, healthy: true }),
          close: vi.fn().mockResolvedValue(undefined),
        };

        const engine = createEngine(defineEngineConfiguration({
          policy: {
            role: 'http',
            processingIntervalSeconds: 5,
            triggerProcessingMaxAttempts: 3,
            actionDeliveryMaxAttempts: 3,
            stuckThresholdSeconds: 300,
            cleanupIntervalSeconds: 60,
            retentionDays: 30,
            syncLogRetentionDays: 7,
            mockOutbound: true,
          },
          appDatabase: {
            type: driver,
            connectionString:
              `${driver}://bridgekit:secret@db/bridgekit`,
          },
          systemConnections: {},
          integration: {
            contributionModule,
            systems: bridgekitSystemContribution.systems,
            mappingSystemIds: bridgekitSystemContribution.mappingSystemIds,
          },
        }), new FastifyBreeRuntimeHost({
          host: '127.0.0.1',
          port: 0,
        }), {
          appDatabaseSession: session,
        });

        await engine.start();
        const statements = fixture.execute.mock.calls
          .map(([sql]) => String(sql))
          .join('\n');
        const mappingTable = fixture.execute.mock.calls
          .map(([sql]) => String(sql))
          .find((sql) =>
            /CREATE TABLE mappings \(/u.test(sql) &&
            sql.includes('mapping_history_key'),
          );
        expect(mappingTable).toContain('active_external_key');
        expect(statements).not.toContain('INSERT OR IGNORE');
        expect(statements).not.toContain('CREATE INDEX IF NOT EXISTS');
        expect(statements).not.toContain('WHERE deleted_at IS NULL');
        expect(statements).not.toMatch(
          /(?:id|system_id|entity_id|person_id) TEXT/u,
        );
        await engine.stop();
        expect(session.close).toHaveBeenCalledOnce();
      },
    );
  },
);

interface FixtureColumn {
  name: string;
  type: string;
  notnull: number;
  pk: number;
}

interface FixtureForeignKey {
  table_name: string;
  column_name: string;
  referenced_table_name: string;
}

function createMysqlSchemaFixture() {
  const tables = new Map<string, FixtureColumn[]>();
  const indexes = new Set<string>();
  const foreignKeys: FixtureForeignKey[] = [];
  const versions = new Set<number>();
  const execute = vi.fn(async (
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<{ rows: Record<string, unknown>[]; affectedRows: number }> => {
    const statement = String(sql);
    const createTable = statement.match(
      /CREATE TABLE (?:IF NOT EXISTS )?([A-Za-z_][A-Za-z0-9_]*)\s*\(([\s\S]*)\)/u,
    );
    if (createTable?.[1] !== undefined && createTable[2] !== undefined) {
      const columns = createTable[2].split('\n').flatMap((line) => {
        const column = line.trim().match(
          /^([A-Za-z_][A-Za-z0-9_]*)\s+([A-Za-z0-9]+)(?:\([\d, ]+\))?/u,
        );
        if (
          column?.[1] === undefined ||
          column[2] === undefined ||
          [
            'CHECK',
            'CONSTRAINT',
            'FOREIGN',
            'INDEX',
            'PRIMARY',
            'UNIQUE',
          ].includes(column[1].toUpperCase())
        ) {
          return [];
        }
        return [{
          name: column[1],
          type: column[2],
          notnull: line.toUpperCase().includes('NOT NULL') ? 1 : 0,
          pk: line.toUpperCase().includes('PRIMARY KEY') ? 1 : 0,
        }];
      });
      tables.set(createTable[1], columns);
      for (const match of statement.matchAll(
        /\b(?:UNIQUE KEY|INDEX)\s+([A-Za-z_][A-Za-z0-9_]*)/gu,
      )) {
        if (match[1] !== undefined) indexes.add(match[1]);
      }
      for (const match of statement.matchAll(
        /FOREIGN KEY\s*\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*\)\s*REFERENCES\s+([A-Za-z_][A-Za-z0-9_]*)/gu,
      )) {
        if (match[1] !== undefined && match[2] !== undefined) {
          foreignKeys.push({
            table_name: createTable[1],
            column_name: match[1],
            referenced_table_name: match[2],
          });
        }
      }
    }
    const createIndex = statement.match(
      /CREATE (?:UNIQUE )?INDEX ([A-Za-z_][A-Za-z0-9_]*)/u,
    );
    if (createIndex?.[1] !== undefined) {
      indexes.add(createIndex[1]);
    }
    if (statement.includes('INSERT INTO _schema_version')) {
      const version = Number(parameters[0]);
      if (Number.isInteger(version)) versions.add(version);
    }

    if (statement.includes('GET_LOCK')) {
      return { rows: [{ acquired: 1 }], affectedRows: 0 };
    }
    if (
      statement.includes('SELECT version FROM _schema_version') &&
      statement.includes('WHERE version = ?')
    ) {
      return {
        rows: versions.has(Number(parameters[0]))
          ? [{ version: Number(parameters[0]) }]
          : [],
        affectedRows: 0,
      };
    }
    if (statement.includes('SELECT version FROM _schema_version')) {
      return {
        rows: [...versions].map((version) => ({ version })),
        affectedRows: 0,
      };
    }
    if (statement.includes('information_schema.tables')) {
      return {
        rows: [...tables.keys()].map((table_name) => ({ table_name })),
        affectedRows: 0,
      };
    }
    if (statement.includes('information_schema.statistics')) {
      return {
        rows: [...indexes].map((index_name) => ({ index_name })),
        affectedRows: 0,
      };
    }
    if (statement.includes('column_name AS `from`')) {
      const tableName = statement.match(
        /table_name = '([A-Za-z_][A-Za-z0-9_]*)'/u,
      )?.[1];
      return {
        rows: foreignKeys
          .filter(({ table_name }) => table_name === tableName)
          .map(({ column_name, referenced_table_name }) => ({
            from: column_name,
            table: referenced_table_name,
            to: 'id',
          })),
        affectedRows: 0,
      };
    }
    if (statement.includes('information_schema.key_column_usage')) {
      return { rows: foreignKeys, affectedRows: 0 };
    }
    if (statement.includes('column_name AS name')) {
      const tableName = statement.match(
        /table_name = '([A-Za-z_][A-Za-z0-9_]*)'/u,
      )?.[1];
      return {
        rows: tableName === undefined ? [] : tables.get(tableName) ?? [],
        affectedRows: 0,
      };
    }
    if (statement.includes('information_schema.columns')) {
      return {
        rows: [...tables.entries()].flatMap(([table_name, columns]) =>
          columns.map(({ name }) => ({
            table_name,
            column_name: name,
          })),
        ),
        affectedRows: 0,
      };
    }
    return { rows: [], affectedRows: 0 };
  });
  return { execute };
}
