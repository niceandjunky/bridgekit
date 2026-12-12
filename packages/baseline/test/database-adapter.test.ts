// SPDX-License-Identifier: Apache-2.0
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import { readFileSync } from 'node:fs';
import {
  createDatabaseAdapter,
  DatabaseAdapterError,
  type DatabaseSession,
} from '../src/index.js';

const mysqlDriver = vi.hoisted(() => ({
  createPool: vi.fn(),
}));
const postgresDriver = vi.hoisted(() => ({
  Pool: vi.fn(),
}));
const tlsFiles = vi.hoisted(() => ({
  readFile: vi.fn(),
}));

vi.mock('mysql2/promise', () => ({
  createPool: mysqlDriver.createPool,
}));
vi.mock('pg', () => ({
  Pool: postgresDriver.Pool,
}));
vi.mock('node:fs/promises', () => ({
  readFile: tlsFiles.readFile,
}));

const generatedTlsFiles = {
  caFile: process.env.TEST_DATABASE_TLS_CA_FILE,
  certFile: process.env.TEST_DATABASE_TLS_CERT_FILE,
  keyFile: process.env.TEST_DATABASE_TLS_KEY_FILE,
};

describe('Database Adapters', () => {
  const sessions: DatabaseSession[] = [];

  beforeEach(() => {
    mysqlDriver.createPool.mockReset();
    postgresDriver.Pool.mockReset();
    tlsFiles.readFile.mockReset();
  });

  afterEach(async () => {
    await Promise.all(sessions.splice(0).map((session) => session.close()));
  });

  it('normalizes SQLite query values through the shared session', async () => {
    const session = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    sessions.push(session);

    await session.execute(`
      CREATE TABLE records (
        id INTEGER PRIMARY KEY,
        active BOOLEAN NOT NULL,
        metadata JSON,
        created_at DATETIME NOT NULL
      )
    `);
    const inserted = await session.execute(
      `INSERT INTO records (active, metadata, created_at)
       VALUES (?, ?, ?)`,
      [true, { source: 'test' }, new Date('2026-02-03T04:05:06Z')],
    );
    const records = await session.execute<{
      id: number;
      active: boolean;
      metadata: { source: string };
      created_at: string;
    }>(
      'SELECT id, active, metadata, created_at FROM records',
    );

    expect(session.dialect).toBe('sqlite');
    expect(inserted).toEqual({
      rows: [],
      affectedRows: 1,
    });
    expect(records).toEqual({
      rows: [{
        id: 1,
        active: true,
        metadata: { source: 'test' },
        created_at: '2026-02-03T04:05:06.000Z',
      }],
      affectedRows: 0,
    });
  });

  it.each(['mysql', 'mariadb'] as const)(
    'reuses the shared pooled session implementation for %s',
    async (dialect) => {
      const execute = vi.fn().mockResolvedValue([
        [{
          active: 1,
          metadata: '{"source":"test"}',
          created_at: '2026-02-03 04:05:06',
        }],
        [
          { name: 'active', typeName: 'TINY', columnLength: 1 },
          { name: 'metadata', typeName: 'JSON' },
          { name: 'created_at', typeName: 'DATETIME' },
        ],
      ]);
      const end = vi.fn().mockResolvedValue(undefined);
      mysqlDriver.createPool.mockReturnValue({
        getConnection: vi.fn().mockResolvedValue({
          execute,
          release: vi.fn(),
        }),
        end,
      });
      const session = await createDatabaseAdapter({
        type: dialect,
        connectionString:
          `${dialect}://test-user:test-password@database.example.test/bridgekit`,
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 4,
          acquisitionTimeoutMs: 250,
          idleTimeoutMs: 500,
        },
      });
      sessions.push(session);

      const first = await session.execute('SELECT * FROM records');
      const second = await session.execute('SELECT * FROM records');

      expect(session.dialect).toBe(dialect);
      expect(first).toEqual({
        rows: [{
          active: true,
          metadata: { source: 'test' },
          created_at: '2026-02-03T04:05:06.000Z',
        }],
        affectedRows: 0,
      });
      expect(second).toEqual(first);
      expect(mysqlDriver.createPool).toHaveBeenCalledTimes(1);
      expect(mysqlDriver.createPool).toHaveBeenCalledWith(
        expect.objectContaining({
          connectionLimit: 4,
          idleTimeout: 500,
          allowPublicKeyRetrieval: true,
          connectTimeout: 250,
          host: 'database.example.test',
          user: 'test-user',
          database: 'bridgekit',
        }),
      );
    },
  );

  it.each(['mysql', 'mariadb'] as const)(
    'normalizes Date parameters for %s',
    async (dialect) => {
      const execute = vi.fn().mockResolvedValue([{
        affectedRows: 1,
      }, []]);
      const end = vi.fn().mockResolvedValue(undefined);
      mysqlDriver.createPool.mockReturnValue({
        getConnection: vi.fn().mockResolvedValue({
          execute,
          release: vi.fn(),
        }),
        end,
      });
      const session = await createDatabaseAdapter({
        type: dialect,
        connectionString:
          `${dialect}://test-user:test-password@database.example.test/bridgekit`,
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 1,
          acquisitionTimeoutMs: 250,
          idleTimeoutMs: 500,
        },
      });
      sessions.push(session);

      await session.execute(
        'INSERT INTO records (active, metadata, recorded_at) VALUES (?, ?, ?)',
        [
          true,
          { source: dialect },
          new Date('2026-02-03T04:05:06.000Z'),
        ],
      );

      expect(execute).toHaveBeenNthCalledWith(
        2,
        'INSERT INTO records (active, metadata, recorded_at) VALUES (?, ?, ?)',
        [
          1,
          JSON.stringify({ source: dialect }),
          '2026-02-03 04:05:06.000',
        ],
      );
    },
  );

  it('retries parameterless MySQL DDL without a prepared statement', async () => {
    const unsupportedPreparedStatement = Object.assign(
      new Error('This command is not supported in the prepared statement protocol'),
      { code: 'ER_UNSUPPORTED_PS' },
    );
    const execute = vi.fn()
      .mockResolvedValueOnce([{
        affectedRows: 0,
      }, []])
      .mockRejectedValueOnce(unsupportedPreparedStatement);
    const query = vi.fn().mockResolvedValue([{
      affectedRows: 0,
    }, []]);
    const end = vi.fn().mockResolvedValue(undefined);
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn().mockResolvedValue({
        execute,
        query,
        release: vi.fn(),
      }),
      end,
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 250,
        idleTimeoutMs: 500,
      },
    });
    sessions.push(session);

    const sql = `
      CREATE TRIGGER records_before_insert
      BEFORE INSERT ON records
      FOR EACH ROW SIGNAL SQLSTATE '45000'
    `;
    await expect(session.execute(sql)).resolves.toEqual({
      rows: [],
      affectedRows: 0,
    });

    expect(query).toHaveBeenCalledWith(sql);
  });

  it('normalizes PostgreSQL rows through its bounded pool', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{
        active: true,
        metadata: { source: 'test' },
        created_at: new Date('2026-02-03T04:05:06Z'),
        optional: null,
      }],
      rowCount: 1,
      command: 'SELECT',
    });
    const end = vi.fn().mockResolvedValue(undefined);
    postgresDriver.Pool.mockImplementation(function createPool() {
      return {
        connect: vi.fn().mockResolvedValue({
          query,
          release: vi.fn(),
        }),
        query,
        end,
      };
    });
    const session = await createDatabaseAdapter({
      type: 'postgres',
      connectionString:
        'postgres://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 4,
        acquisitionTimeoutMs: 250,
        idleTimeoutMs: 500,
      },
    });
    sessions.push(session);

    const result = await session.execute(
      'SELECT * FROM records WHERE active = $1',
      [true],
    );

    expect(session.dialect).toBe('postgres');
    expect(result).toEqual({
      rows: [{
        active: true,
        metadata: { source: 'test' },
        created_at: '2026-02-03T04:05:06.000Z',
        optional: null,
      }],
      affectedRows: 0,
    });
    expect(postgresDriver.Pool).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith(
      'SELECT * FROM records WHERE active = $1',
      [true],
    );
    expect(postgresDriver.Pool).toHaveBeenCalledWith(
      expect.objectContaining({
        max: 4,
        connectionTimeoutMillis: 250,
        idleTimeoutMillis: 500,
        host: 'database.example.test',
        user: 'test-user',
        database: 'bridgekit',
      }),
    );
  });

  it('normalizes PostgreSQL multi-statement results', async () => {
    const query = vi.fn().mockResolvedValue([
      { rows: [], rowCount: null, command: 'CREATE' },
      { rows: [{ id: 1 }], rowCount: 1, command: 'INSERT' },
    ]);
    const end = vi.fn().mockResolvedValue(undefined);
    postgresDriver.Pool.mockImplementation(function createPool() {
      return {
        connect: vi.fn().mockResolvedValue({
          query,
          release: vi.fn(),
        }),
        query,
        end,
      };
    });
    const session = await createDatabaseAdapter({
      type: 'postgres',
      connectionString:
        'postgres://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 4,
        acquisitionTimeoutMs: 250,
        idleTimeoutMs: 500,
      },
    });
    sessions.push(session);

    await expect(session.execute(
      "CREATE TABLE records(id INTEGER); INSERT INTO records(id) VALUES (1) RETURNING id;",
    )).resolves.toEqual({
      rows: [{ id: 1 }],
      affectedRows: 1,
    });
    expect(query).toHaveBeenCalledWith(
      "CREATE TABLE records(id INTEGER); INSERT INTO records(id) VALUES (1) RETURNING id;",
    );
  });

  it('commits and rolls back SQLite transactions through the session seam', async () => {
    const session = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    sessions.push(session);
    await session.execute('CREATE TABLE records (id INTEGER PRIMARY KEY)');
    await session.transaction(async (transaction) => {
      await transaction.execute('INSERT INTO records (id) VALUES (?)', [1]);
    });

    await expect(session.transaction(async (transaction) => {
      await transaction.execute('INSERT INTO records (id) VALUES (?)', [2]);
      throw new Error('reject transaction');
    })).rejects.toThrow('reject transaction');

    await expect(session.execute('SELECT id FROM records ORDER BY id'))
      .resolves.toEqual({
        rows: [{ id: 1 }],
        affectedRows: 0,
      });
  });

  it('reports health and rejects new work after closing', async () => {
    const session = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    sessions.push(session);

    await expect(session.health()).resolves.toEqual({
      dialect: 'sqlite',
      healthy: true,
    });
    await session.close();
    await expect(session.close()).resolves.toBeUndefined();
    await expect(session.execute('SELECT 1')).rejects.toMatchObject({
      kind: 'operation',
      retryable: false,
      ambiguous: false,
      detail: 'Database session is closed',
    });
  });

  it.each([
    ['ER_ACCESS_DENIED_ERROR', 'authentication', false, false],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls', false, false],
    ['ETIMEDOUT', 'timeout', true, true],
    ['PROTOCOL_CONNECTION_LOST', 'connection_lost', true, true],
    ['ER_LOCK_DEADLOCK', 'deadlock', true, false],
    ['ER_DUP_ENTRY', 'constraint', false, false],
    ['ER_BAD_NULL_ERROR', 'constraint', false, false],
    ['ER_CHECK_CONSTRAINT_VIOLATED', 'constraint', false, false],
    ['ER_CONSTRAINT_FAILED', 'constraint', false, false],
    ['ER_NO_SUCH_TABLE', 'schema', false, false],
    ['ECONNREFUSED', 'open', true, false],
    ['ER_BAD_DB_ERROR', 'operation', false, true],
  ] as const)(
    'classifies redacted MySQL %s failures as %s',
    async (code, kind, retryable, ambiguous) => {
      const secret = 'password=database-secret';
      const failure = {
        code,
        message: `driver exposed ${secret}`,
      };
      const execute = vi.fn(async (sql: string) => {
        if (sql.startsWith('SET SESSION time_zone')) return [[], []];
        throw failure;
      });
      mysqlDriver.createPool.mockReturnValue({
        getConnection: vi.fn().mockResolvedValue({
          execute,
          release: vi.fn(),
        }),
        end: vi.fn().mockResolvedValue(undefined),
      });
      const session = await createDatabaseAdapter({
        type: 'mysql',
        connectionString:
          'mysql://test-user:database-secret@database.example.test/bridgekit',
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 2,
          acquisitionTimeoutMs: 100,
          idleTimeoutMs: 100,
        },
      });
      sessions.push(session);

      const operation = session.execute('UPDATE records SET active = 1');

      await expect(operation).rejects.toBeInstanceOf(DatabaseAdapterError);
      await expect(operation).rejects.toMatchObject({
        kind,
        retryable,
        ambiguous,
      });
      await expect(operation).rejects.not.toMatchObject({
        message: expect.stringContaining(secret),
        detail: expect.stringContaining(secret),
      });
    },
  );

  it('classifies and redacts MySQL connection-acquisition failures', async () => {
    const secret = 'database-secret';
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn().mockRejectedValue({
        code: 'ER_ACCESS_DENIED_ERROR',
        message: `driver exposed ${secret}`,
      }),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        `mysql://test-user:${secret}@database.example.test/bridgekit`,
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    const operation = session.execute('SELECT 1');

    await expect(operation).rejects.toMatchObject({
      kind: 'authentication',
      message: 'Database authentication failed',
      detail: 'Database authentication failed',
    });
    await expect(operation).rejects.not.toHaveProperty(
      'message',
      expect.stringContaining(secret),
    );
  });

  it.each([
    `
      /* transaction update */
      WITH selected AS (
        SELECT id FROM records WHERE active = 0
      )
      UPDATE records
      JOIN selected ON selected.id = records.id
      SET records.active = 1
    `,
    `
      WITH deleted AS (
        DELETE FROM stale_records
        RETURNING id
      )
      SELECT id FROM deleted
    `,
    'EXPLAIN (ANALYZE TRUE) UPDATE records SET active = 1',
    'EXPLAIN ANALYZE CREATE TABLE copied AS SELECT * FROM records',
  ])('marks executable mutations as ambiguous after connection loss', async (sql) => {
    const failure = {
      code: 'PROTOCOL_CONNECTION_LOST',
      message: 'connection lost',
    };
    const execute = vi.fn(async (sql: string) => {
      if (sql.startsWith('SET SESSION time_zone')) return [[], []];
      throw failure;
    });
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn().mockResolvedValue({
        execute,
        release: vi.fn(),
      }),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const session = await createDatabaseAdapter({
      type: 'mariadb',
      connectionString:
        'mariadb://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    await expect(session.execute(sql)).rejects.toMatchObject({
      kind: 'connection_lost',
      retryable: true,
      ambiguous: true,
    });
  });

  it.each([
    `WITH selected AS (
       SELECT 'UPDATE' AS operation
     )
     SELECT * FROM selected`,
    'EXPLAIN UPDATE records SET active = 1',
    'EXPLAIN (ANALYZE FALSE) UPDATE records SET active = 1',
  ])('does not mark a read-only statement as ambiguous', async (sql) => {
    const failure = {
      code: 'PROTOCOL_CONNECTION_LOST',
      message: 'connection lost',
    };
    const execute = vi.fn(async (sql: string) => {
      if (sql.startsWith('SET SESSION time_zone')) return [[], []];
      throw failure;
    });
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn().mockResolvedValue({
        execute,
        release: vi.fn(),
      }),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    await expect(session.execute(sql)).rejects.toMatchObject({
      kind: 'connection_lost',
      retryable: true,
      ambiguous: false,
    });
  });

  it('times out MySQL pool acquisition and releases a late connection', async () => {
    let resolveConnection:
      | ((connection: { release: () => void }) => void)
      | undefined;
    const lateRelease = vi.fn();
    const pendingConnection = new Promise<{ release: () => void }>(
      (resolve) => {
        resolveConnection = resolve;
      },
    );
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn().mockReturnValue(pendingConnection),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 5,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    await expect(session.execute('SELECT 1')).rejects.toMatchObject({
      kind: 'timeout',
      retryable: true,
      ambiguous: false,
    });
    resolveConnection?.({ release: lateRelease });
    await Promise.resolve();
    expect(lateRelease).toHaveBeenCalledTimes(1);
  });

  it('does not load TLS files unless TLS is enabled', async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn(),
      end,
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
        caFile: undefined,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    expect(tlsFiles.readFile).not.toHaveBeenCalled();
  });

  it('loads configured TLS files only through the enabled policy', async () => {
    const ca = Buffer.from('CA CERTIFICATE');
    tlsFiles.readFile.mockResolvedValue(ca);
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn(),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
        caFile: '/credentials/database-ca.pem',
        serverName: 'database.example.test',
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    expect(tlsFiles.readFile).toHaveBeenCalledTimes(1);
    expect(tlsFiles.readFile).toHaveBeenCalledWith(
      '/credentials/database-ca.pem',
    );
    expect(mysqlDriver.createPool).toHaveBeenCalledWith(
      expect.objectContaining({
        ssl: {
          rejectUnauthorized: true,
          ca,
          servername: 'database.example.test',
        },
      }),
    );
  });

  it('redacts TLS file errors', async () => {
    const secret = '-----BEGIN PRIVATE KEY-----';
    tlsFiles.readFile.mockRejectedValue(new Error(
      `ENOENT /credentials/key.pem containing ${secret}`,
    ));

    const operation = createDatabaseAdapter({
      type: 'postgres',
      connectionString:
        'postgres://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: true,
        rejectUnauthorized: true,
        keyFile: '/credentials/key.pem',
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });

    await expect(operation).rejects.toMatchObject({
      kind: 'tls',
      message: 'Could not load database TLS files',
      detail: 'Could not load database TLS files',
    });
    await expect(operation).rejects.not.toHaveProperty(
      'message',
      expect.stringContaining(secret),
    );
  });

  it.each([
    ['28P01', 'authentication', false, false],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls', false, false],
    ['57014', 'timeout', true, true],
    ['08006', 'connection_lost', true, true],
    ['40P01', 'deadlock', true, false],
    ['23505', 'constraint', false, false],
    ['42P01', 'schema', false, false],
    ['ECONNREFUSED', 'open', true, false],
    ['XX000', 'operation', false, true],
  ] as const)(
    'classifies redacted PostgreSQL %s failures as %s',
    async (code, kind, retryable, ambiguous) => {
      const secret = 'password=database-secret';
      const query = vi.fn().mockRejectedValue({
        code,
        message: `driver exposed ${secret}`,
      });
      postgresDriver.Pool.mockImplementation(function createPool() {
        return {
          query,
          end: vi.fn().mockResolvedValue(undefined),
        };
      });
      const session = await createDatabaseAdapter({
        type: 'postgres',
        connectionString:
          'postgres://test-user:database-secret@database.example.test/bridgekit',
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 2,
          acquisitionTimeoutMs: 100,
          idleTimeoutMs: 100,
        },
      });
      sessions.push(session);

      const operation = session.execute('UPDATE records SET active = TRUE');

      await expect(operation).rejects.toMatchObject({
        kind,
        retryable,
        ambiguous,
      });
      await expect(operation).rejects.not.toHaveProperty(
        'message',
        expect.stringContaining(secret),
      );
    },
  );

  it('classifies code-less PostgreSQL pool timeouts', async () => {
    const query = vi.fn().mockRejectedValue(
      new Error('timeout exceeded when trying to connect'),
    );
    postgresDriver.Pool.mockImplementation(function createPool() {
      return {
        query,
        end: vi.fn().mockResolvedValue(undefined),
      };
    });
    const session = await createDatabaseAdapter({
      type: 'postgres',
      connectionString:
        'postgres://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    await expect(session.execute('SELECT 1')).rejects.toMatchObject({
      kind: 'timeout',
      retryable: true,
      ambiguous: false,
      detail: 'Database operation timed out',
    });
  });

  it('normalizes PostgreSQL affected rows from the command result', async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [],
      rowCount: 2,
      command: 'UPDATE',
    });
    postgresDriver.Pool.mockImplementation(function createPool() {
      return {
        query,
        end: vi.fn().mockResolvedValue(undefined),
      };
    });
    const session = await createDatabaseAdapter({
      type: 'postgres',
      connectionString:
        'postgres://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    await expect(session.execute(`
      WITH records_to_update AS (
        SELECT id FROM records WHERE active = FALSE
      )
      UPDATE records
      SET active = TRUE
      FROM records_to_update
      WHERE records.id = records_to_update.id
    `)).resolves.toEqual({
      rows: [],
      affectedRows: 2,
    });
  });

  it('closes remote pools once and rejects new work', async () => {
    const end = vi.fn().mockResolvedValue(undefined);
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn(),
      end,
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    await session.close();
    await session.close();

    expect(end).toHaveBeenCalledTimes(1);
    await expect(session.execute('SELECT 1')).rejects.toMatchObject({
      kind: 'operation',
      detail: 'Database session is closed',
    });
  });

  it('executes MySQL transactions and normalizes affected rows', async () => {
    const execute = vi.fn().mockResolvedValue([
      { affectedRows: 2 },
      [],
    ]);
    const connection = {
      beginTransaction: vi.fn().mockResolvedValue(undefined),
      execute,
      commit: vi.fn().mockResolvedValue(undefined),
      rollback: vi.fn().mockResolvedValue(undefined),
      release: vi.fn(),
    };
    mysqlDriver.createPool.mockReturnValue({
      getConnection: vi.fn().mockResolvedValue(connection),
      end: vi.fn().mockResolvedValue(undefined),
    });
    const session = await createDatabaseAdapter({
      type: 'mysql',
      connectionString:
        'mysql://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    const result = await session.transaction((transaction) =>
      transaction.execute('UPDATE records SET active = 1'));

    expect(result).toEqual({
      rows: [],
      affectedRows: 2,
    });
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it('sets MySQL transaction read-only mode before beginning a transaction',
    async () => {
      const execute = vi.fn().mockResolvedValue([[], []]);
      const connection = {
        beginTransaction: vi.fn().mockResolvedValue(undefined),
        execute,
        commit: vi.fn().mockResolvedValue(undefined),
        rollback: vi.fn().mockResolvedValue(undefined),
        release: vi.fn(),
      };
      mysqlDriver.createPool.mockReturnValue({
        getConnection: vi.fn().mockResolvedValue(connection),
        end: vi.fn().mockResolvedValue(undefined),
      });
      const session = await createDatabaseAdapter({
        type: 'mariadb',
        connectionString:
          'mariadb://test-user:test-password@database.example.test/bridgekit',
        tls: {
          enabled: false,
          rejectUnauthorized: true,
        },
        pool: {
          maxConnections: 1,
          acquisitionTimeoutMs: 100,
          idleTimeoutMs: 100,
        },
      });
      sessions.push(session);

      await session.readonlyTransaction?.((transaction) =>
        transaction.execute('SELECT 1 AS healthy'));

      expect(execute).toHaveBeenNthCalledWith(
        2,
        'SET TRANSACTION READ ONLY',
      );
      expect(connection.beginTransaction).toHaveBeenCalledOnce();
      expect(connection.commit).toHaveBeenCalledOnce();
    },
  );

  it('executes PostgreSQL transactions and normalizes affected rows', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ rows: [], rowCount: null })
      .mockResolvedValueOnce({ rows: [], rowCount: 2 })
      .mockResolvedValueOnce({ rows: [], rowCount: null });
    const client = {
      query,
      release: vi.fn(),
    };
    postgresDriver.Pool.mockImplementation(function createPool() {
      return {
        connect: vi.fn().mockResolvedValue(client),
        end: vi.fn().mockResolvedValue(undefined),
      };
    });
    const session = await createDatabaseAdapter({
      type: 'postgres',
      connectionString:
        'postgres://test-user:test-password@database.example.test/bridgekit',
      tls: {
        enabled: false,
        rejectUnauthorized: true,
      },
      pool: {
        maxConnections: 1,
        acquisitionTimeoutMs: 100,
        idleTimeoutMs: 100,
      },
    });
    sessions.push(session);

    const result = await session.transaction((transaction) =>
      transaction.execute('UPDATE records SET active = TRUE'));

    expect(result).toEqual({
      rows: [],
      affectedRows: 2,
    });
    expect(query.mock.calls.map(([sql]) => sql)).toEqual([
      'BEGIN',
      'UPDATE records SET active = TRUE',
      'COMMIT',
    ]);
    expect(client.release).toHaveBeenCalledTimes(1);
  });

  it('classifies SQLite constraint and schema failures without raw detail', async () => {
    const session = await createDatabaseAdapter({
      type: 'sqlite',
      connectionString: ':memory:',
    });
    sessions.push(session);
    await session.execute(
      'CREATE TABLE records (id INTEGER PRIMARY KEY, value TEXT UNIQUE)',
    );
    await session.execute(
      'INSERT INTO records (id, value) VALUES (?, ?)',
      [1, 'secret-value'],
    );

    const constraint = session.execute(
      'INSERT INTO records (id, value) VALUES (?, ?)',
      [2, 'secret-value'],
    );
    await expect(constraint).rejects.toMatchObject({
      kind: 'constraint',
      retryable: false,
      ambiguous: false,
    });
    await expect(constraint).rejects.not.toHaveProperty(
      'detail',
      expect.stringContaining('secret-value'),
    );

    await expect(session.execute('SELECT * FROM missing_records'))
      .rejects.toMatchObject({
        kind: 'schema',
        detail: 'SQLite schema or statement is invalid',
      });
  });

  it('redacts SQLite open failures', async () => {
    const connectionString = '/credentials/database-secret/missing.db';

    const operation = createDatabaseAdapter({
      type: 'sqlite',
      connectionString,
    });

    await expect(operation).rejects.toMatchObject({
      kind: 'open',
      detail: 'Could not open SQLite database',
    });
    await expect(operation).rejects.not.toHaveProperty(
      'message',
      expect.stringContaining(connectionString),
    );
  });

  if (
    generatedTlsFiles.caFile !== undefined
    && generatedTlsFiles.certFile !== undefined
    && generatedTlsFiles.keyFile !== undefined
  ) {
    it('loads generated TLS certificate fixtures through the adapter',
      async () => {
        tlsFiles.readFile.mockImplementation(async (file) =>
          readFileSync(String(file)));
        const end = vi.fn().mockResolvedValue(undefined);
        mysqlDriver.createPool.mockReturnValue({ end });

        const session = await createDatabaseAdapter({
          type: 'mysql',
          connectionString:
            'mysql://test-user:test-password@database.example.test/bridgekit',
          tls: {
            enabled: true,
            rejectUnauthorized: true,
            caFile: generatedTlsFiles.caFile,
            certFile: generatedTlsFiles.certFile,
            keyFile: generatedTlsFiles.keyFile,
          },
          pool: {
            maxConnections: 1,
            acquisitionTimeoutMs: 100,
            idleTimeoutMs: 100,
          },
        });
        sessions.push(session);

        const options = mysqlDriver.createPool.mock.calls[0]?.[0] as {
          ssl: { ca: Buffer; cert: Buffer; key: Buffer };
        };
        expect(options.ssl.ca.toString()).toContain('BEGIN CERTIFICATE');
        expect(options.ssl.cert.toString()).toContain('BEGIN CERTIFICATE');
        expect(options.ssl.key.toString()).toContain('PRIVATE KEY');
      });
  }
});

const liveConnectionVariables = {
  postgres: 'TEST_POSTGRES_CONNECTION',
  mysql: 'TEST_MYSQL_CONNECTION',
  mariadb: 'TEST_MARIADB_CONNECTION',
} as const;
const liveDatabaseCases = (
  Object.entries(liveConnectionVariables) as Array<[
    keyof typeof liveConnectionVariables,
    string,
  ]>
).flatMap(([dialect, variable]) => {
  const connectionString = process.env[variable];
  return connectionString === undefined
    ? []
    : [{ dialect, connectionString }];
});

describe.each(liveDatabaseCases)(
  '$dialect live Database Adapter contract',
  ({ dialect, connectionString }) => {
    it('normalizes values and rolls transactions back against a server',
      async () => {
        vi.doUnmock('mysql2/promise');
        vi.doUnmock('pg');
        vi.resetModules();
        const liveModule = await import('../src/index.js');
        const session = await liveModule.createDatabaseAdapter({
          type: dialect,
          connectionString,
          tls: {
            enabled: false,
            rejectUnauthorized: true,
          },
          pool: {
            maxConnections: 2,
            acquisitionTimeoutMs: 5_000,
            idleTimeoutMs: 30_000,
          },
        });

        try {
          await expect(session.health()).resolves.toEqual({
            dialect,
            healthy: true,
          });
          await session.execute(
            'DROP TABLE IF EXISTS bridgekit_database_matrix_contract',
          );
          await session.execute(`
            CREATE TABLE bridgekit_database_matrix_contract (
              id INTEGER PRIMARY KEY,
              active BOOLEAN NOT NULL,
              payload JSON NOT NULL,
              recorded_at TIMESTAMP NOT NULL
            )
          `);
          await session.execute(`
            INSERT INTO bridgekit_database_matrix_contract
              (id, active, payload, recorded_at)
            VALUES (${
              dialect === 'postgres' ? '$1, $2, $3, $4' : '?, ?, ?, ?'
            })
          `, [
            1,
            true,
            { source: dialect },
            new Date('2026-02-03T04:05:06.000Z'),
          ]);
          await expect(session.transaction(async (transaction) => {
            await transaction.execute(
              'INSERT INTO bridgekit_database_matrix_contract ' +
                `(id, active, payload, recorded_at) VALUES (${
                  dialect === 'postgres'
                    ? '$1, $2, $3, $4'
                    : '?, ?, ?, ?'
                })`,
              [
                2,
                false,
                { source: 'rollback' },
                new Date('2026-02-03T04:06:06.000Z'),
              ],
            );
            throw new Error('roll back live contract');
          })).rejects.toThrow('roll back live contract');

          const rows = await session.execute<{
            id: number;
            active: boolean;
            payload: { source: string };
            recorded_at: string;
          }>(`
            SELECT id, active, payload, recorded_at
            FROM bridgekit_database_matrix_contract
            ORDER BY id
          `);
          expect(rows).toEqual({
            rows: [{
              id: 1,
              active: true,
              payload: { source: dialect },
              recorded_at: '2026-02-03T04:05:06.000Z',
            }],
            affectedRows: 0,
          });
        } finally {
          await session.execute(
            'DROP TABLE IF EXISTS bridgekit_database_matrix_contract',
          );
          await session.close();
        }
      });
  },
);
