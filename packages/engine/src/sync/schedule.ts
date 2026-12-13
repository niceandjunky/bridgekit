// SPDX-License-Identifier: Apache-2.0
import type {
  ManualSyncRunRequest,
  SyncPersistenceModule,
  SyncScheduleInspection,
  UpdateSyncScheduleRecurrenceInput,
} from '../contracts/sync-persistence.js';
import type {
  SyncScheduleAdvancementOptions,
  SyncScheduleAdvancementOutcome,
  SyncScheduleDefinition,
  SyncScheduleRegistration,
} from '../contracts/sync-schedule.js';
import {
  getLegacySyncSchedulePersistence,
} from '../persistence/legacy-sync-schedule.js';

interface SynchronousSyncPersistenceConnection {
  readonly sync: SyncPersistenceModule;
}

export class SyncScheduleService {
  public constructor(
    private readonly database: SynchronousSyncPersistenceConnection,
  ) {}

  public register(
    input: SyncScheduleDefinition,
    now = new Date(),
  ): SyncScheduleRegistration {
    return this.database.sync.registerSyncSchedule({
      ...input,
      now,
    });
  }

  public async advance(
    definition: SyncScheduleDefinition,
    options: SyncScheduleAdvancementOptions,
  ): Promise<SyncScheduleAdvancementOutcome> {
    return await getLegacySyncSchedulePersistence(this.database.sync).advance(
      definition,
      options,
      (input, now) => this.register(input, now),
    );
  }

  public getSchedule(
    processName: string,
  ): SyncScheduleRegistration | undefined {
    return getLegacySyncSchedulePersistence(
      this.database.sync,
    ).getSchedule(processName);
  }

  public isBootstrapAwaitingStart(processName: string): boolean {
    return this.database.sync.getLatestBootstrapRun(processName)?.status ===
      'AWAITING_START';
  }

  public inspect(
    processName: string,
    now = new Date(),
  ): SyncScheduleInspection {
    return this.database.sync.inspectSyncSchedule({ processName, now });
  }

  public updateRecurrence(
    input: UpdateSyncScheduleRecurrenceInput,
  ): SyncScheduleInspection {
    return this.database.sync.updateSyncScheduleRecurrence(input);
  }

  public disable(processName: string): SyncScheduleRegistration {
    return this.database.sync.disableSyncSchedule({ processName });
  }

  public enable(
    processName: string,
    now = new Date(),
  ): SyncScheduleRegistration {
    return this.database.sync.enableSyncSchedule({ processName, now });
  }

  public requestManualRun(
    processName: string,
    now = new Date(),
  ): ManualSyncRunRequest {
    return this.database.sync.requestManualSyncRun({
      processName,
      requestedAt: now,
    });
  }
}

export {
  nextOccurrence,
  latestOccurrenceAtOrBefore,
} from './schedule-recurrence.js';
