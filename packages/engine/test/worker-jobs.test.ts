// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import { defineEngineConfiguration } from '../src/engine-configuration.js';
import {
  createEngineWorkerJobs,
  engineWorkerRoot,
} from '../src/worker-jobs.js';

const configuration = defineEngineConfiguration({
  runtimeEnvironment: 'production',
  policy: {
    role: 'all',
    processingIntervalSeconds: 5,
    triggerProcessingMaxAttempts: 4,
    actionDeliveryMaxAttempts: 6,
    stuckThresholdSeconds: 301,
    cleanupIntervalSeconds: 60,
    retentionDays: 30,
    syncLogRetentionDays: 7,
    mockOutbound: true,
  },
  appDatabase: {
    type: 'sqlite',
    connectionString: '/data/bridgekit.db',
  },
  systemConnections: {
    destination: {
      type: 'api',
      apiUrl: 'https://destination.example.test',
      apiToken: 'token',
    },
  },
  integration: {
    systems: [{
      name: 'destination',
      label: 'Destination',
      role: 'destination',
    }],
  },
});

const registryConfiguration = {
  systems: [],
  canonicalEntities: [],
  contracts: [],
  transforms: [],
};

describe('Engine worker jobs', () => {
  it('creates one normalized definition for every worker', () => {
    const jobs = createEngineWorkerJobs({
      runtimeEnvironment: configuration.runtimeEnvironment,
      appDatabase: configuration.appDatabase,
      systemConnections: configuration.systemConnections,
      policy: configuration.policy,
      operationContracts: [{ operation: 'destination.create' }],
      systemConnectionAvailability: {
        destination: { status: 'connected' },
      },
      registryConfiguration,
      mappingSystemIds: { destination: 'destination_id' },
      processReactionModules: ['file:///host/contribution.js'],
      actionDeliveryDriverModules: ['file:///host/contribution.js'],
      hostContributionModules: ['file:///host/contribution.js'],
      syncSchedules: [{
        processName: 'scheduled-sync',
        sourceSystem: 'destination',
        eventType: 'sync-schedule',
        recurrence: { type: 'daily', localTime: '01:00' },
        timeZone: 'UTC',
      }],
      syncBootstrapProcessModule: 'file:///host/bootstrap.js',
      syncProcessModule: 'file:///host/process.js',
    });

    expect(jobs.map(({ name }) => name)).toEqual([
      'processing-worker',
      'action-delivery-worker',
      'cleanup-worker',
      'sync-schedule-worker',
    ]);
    expect(jobs.map(({ interval }) => interval)).toEqual([
      5000,
      5000,
      60_000,
      5000,
    ]);
    expect(jobs.every(({ path }) => path.startsWith(engineWorkerRoot)))
      .toBe(true);
    expect(jobs.map(({ worker }) =>
      worker?.workerData.workerInfoLogsEnabled,
    )).toEqual([false, false, false, false]);
    expect(jobs[0]?.worker?.workerData).toMatchObject({
      dbPath: '/data/bridgekit.db',
      processReactionModules: ['file:///host/contribution.js'],
      registryConfiguration,
      triggerProcessingMaxAttempts: 4,
      stuckThresholdSeconds: 301,
    });
    expect(jobs[1]?.worker?.workerData).toMatchObject({
      systemConnections: configuration.systemConnections,
      actionDeliveryDriverModules: ['file:///host/contribution.js'],
      hostContributionModules: ['file:///host/contribution.js'],
      actionDeliveryMaxAttempts: 6,
      mockOutbound: true,
    });
    expect(jobs[3]?.worker?.workerData).toMatchObject({
      bootstrapProcessModule: 'file:///host/bootstrap.js',
      syncProcessModule: 'file:///host/process.js',
      hostContributionModules: ['file:///host/contribution.js'],
    });
  });

  it('omits the schedule worker when no schedules are configured', () => {
    const jobs = createEngineWorkerJobs({
      runtimeEnvironment: configuration.runtimeEnvironment,
      appDatabase: configuration.appDatabase,
      systemConnections: configuration.systemConnections,
      policy: configuration.policy,
      operationContracts: [],
      systemConnectionAvailability: {},
      registryConfiguration,
      mappingSystemIds: {},
      processReactionModules: [],
      actionDeliveryDriverModules: [],
      hostContributionModules: [],
      syncSchedules: [],
    });

    expect(jobs.map(({ name }) => name)).toEqual([
      'processing-worker',
      'action-delivery-worker',
      'cleanup-worker',
    ]);
  });
});
