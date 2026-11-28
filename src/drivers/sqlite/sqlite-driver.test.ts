// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classifySqliteFailure,
  SqliteDriver,
} from './sqlite-driver.js';

describe('SqliteDriver', () => {
  let directory: string;
  let connectionString: string;
  let fixture: Database.Database;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgekit-sqlite-'));
    connectionString = path.join(directory, 'external.db');
    fixture = new Database(connectionString);
    fixture.exec(`
      CREATE TABLE records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        value TEXT NOT NULL
      )
    `);
  });

  afterEach(() => {
    fixture.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });

  it('opens an existing file and commits a transaction', () => {
    const driver = new SqliteDriver({ connectionString });

    const outcome = driver.execute((database) => {
      const result = database.prepare(
        'INSERT INTO records (value) VALUES (?)',
      ).run('employee-1');
      return Number(result.lastInsertRowid);
    });

    expect(outcome).toEqual({ ok: true, value: 1 });
    expect(fixture.prepare('SELECT value FROM records').all()).toEqual([
      { value: 'employee-1' },
    ]);
  });

  it('rolls back a transaction when its operation fails', () => {
    const driver = new SqliteDriver({ connectionString });

    const outcome = driver.execute((database) => {
      database.prepare(
        'INSERT INTO records (value) VALUES (?)',
      ).run('employee-1');
      throw new Error('operation rejected');
    });

    expect(outcome).toEqual({
      ok: false,
      kind: 'operation',
      retryable: true,
      ambiguous: true,
      detail: 'operation rejected',
      message: 'SQLite operation failed ambiguously: operation rejected',
    });
    expect(fixture.prepare('SELECT value FROM records').all()).toEqual([]);
  });

  it('classifies a missing database as retryable without creating it', () => {
    const missingPath = path.join(directory, 'missing.db');
    const driver = new SqliteDriver({ connectionString: missingPath });

    const outcome = driver.execute(() => undefined);

    expect(outcome).toEqual({
      ok: false,
      kind: 'open',
      retryable: true,
      ambiguous: false,
      detail: expect.stringContaining('unable to open database file'),
      message: expect.stringContaining('Could not open SQLite database'),
    });
    expect(fs.existsSync(missingPath)).toBe(false);
  });

  it('exposes missing schema metadata for System-specific classification', () => {
    const driver = new SqliteDriver({ connectionString });

    const outcome = driver.execute((database) => {
      database.prepare('INSERT INTO missing_records (value) VALUES (?)')
        .run('employee-1');
    });

    expect(outcome).toEqual({
      ok: false,
      kind: 'operation',
      code: 'SQLITE_ERROR',
      retryable: true,
      ambiguous: true,
      detail: 'no such table: missing_records',
      message: expect.stringContaining('no such table: missing_records'),
    });
  });

  it('exposes constraint metadata for System-specific classification', () => {
    fixture.prepare('INSERT INTO records (value) VALUES (?)').run('employee-1');
    fixture.exec('CREATE UNIQUE INDEX records_value ON records (value)');
    const driver = new SqliteDriver({ connectionString });

    const outcome = driver.execute((database) => {
      database.prepare('INSERT INTO records (value) VALUES (?)')
        .run('employee-1');
    });

    expect(outcome).toEqual({
      ok: false,
      kind: 'operation',
      code: 'SQLITE_CONSTRAINT_UNIQUE',
      retryable: true,
      ambiguous: true,
      detail: 'UNIQUE constraint failed: records.value',
      message: expect.stringContaining('UNIQUE constraint failed'),
    });
  });

  it('classifies busy writes as retryable non-ambiguous outcomes', () => {
    fixture.exec('BEGIN EXCLUSIVE');
    const driver = new SqliteDriver({
      connectionString,
      busyTimeoutMs: 10,
    });

    const outcome = driver.execute((database) => {
      database.prepare('INSERT INTO records (value) VALUES (?)')
        .run('employee-1');
    });
    fixture.exec('ROLLBACK');

    expect(outcome).toEqual({
      ok: false,
      kind: 'busy',
      retryable: true,
      ambiguous: false,
      detail: expect.stringContaining('database is locked'),
      message: expect.stringContaining('database is busy'),
    });
  });

  it.each([
    ['SQLITE_BUSY_SNAPSHOT', 'busy'],
    ['SQLITE_LOCKED_SHAREDCACHE', 'locked'],
  ] as const)('classifies extended %s errors as %s', (code, kind) => {
    const outcome = classifySqliteFailure(
      new Database.SqliteError('database unavailable', code),
    );

    expect(outcome).toMatchObject({
      ok: false,
      kind,
      retryable: true,
      ambiguous: false,
    });
  });
});
