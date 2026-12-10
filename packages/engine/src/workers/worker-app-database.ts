// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import {
  databaseSystemConnectionSchema,
  type DatabaseSystemConnection,
} from '../contracts/action-delivery-driver.js';
import type {
  AppPersistenceOptions,
} from '../persistence/app-persistence-contract.js';

export type WorkerAppDatabaseDriver = DatabaseSystemConnection['type'];

export interface WorkerAppDatabaseInput {
  dbPath: string;
  driver?: WorkerAppDatabaseDriver;
  appDatabase?: DatabaseSystemConnection;
  databaseSessionModule?: string;
}

const workerAppDatabaseDriverSchema = z.enum([
  'sqlite',
  'postgres',
  'mysql',
  'mariadb',
]);

export const workerAppDatabaseInputSchema = z.object({
  dbPath: z.string().min(1),
  driver: workerAppDatabaseDriverSchema.optional(),
  appDatabase: databaseSystemConnectionSchema.optional(),
  databaseSessionModule: z.string().min(1).optional(),
});

export const requiredWorkerAppDatabaseInputSchema =
  workerAppDatabaseInputSchema.extend({
    driver: workerAppDatabaseDriverSchema,
  });

export function createWorkerAppDatabaseInput(
  appDatabase: DatabaseSystemConnection,
  databaseSessionModule?: string,
): WorkerAppDatabaseInput & {
  driver: WorkerAppDatabaseDriver;
} {
  return {
    dbPath: appDatabase.connectionString,
    driver: appDatabase.type,
    ...(appDatabase.type === 'sqlite'
      ? {}
      : { appDatabase }),
    ...(databaseSessionModule === undefined
      ? {}
      : { databaseSessionModule }),
  };
}

export function workerAppPersistenceOptions(
  input: WorkerAppDatabaseInput,
): Pick<
  AppPersistenceOptions,
  'connection' | 'driver' | 'databaseConfiguration' | 'sessionModule'
> {
  return {
    connection: input.dbPath,
    driver: input.driver ?? 'sqlite',
    ...(input.appDatabase === undefined
      ? {}
      : { databaseConfiguration: input.appDatabase }),
    ...(input.databaseSessionModule === undefined
      ? {}
      : { sessionModule: input.databaseSessionModule }),
  };
}
