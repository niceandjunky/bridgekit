// SPDX-License-Identifier: Apache-2.0
import type {
  AcceptedManualSyncRunRequest,
  ManualSyncRunRequest,
  SyncPersistenceModule,
  SyncScheduleInspection,
} from '../contracts/sync-persistence.js';

export interface SyncScheduleInspectionOptions {
  now?: Date;
}

export interface SyncScheduleEnableOptions {
  now?: Date;
}

export interface SyncScheduleRunNowOptions {
  now?: Date;
}

export class SyncScheduleOperatorService {
  public constructor(private readonly persistence: SyncPersistenceModule) {}

  public inspect(
    processName: string,
    options: SyncScheduleInspectionOptions = {},
  ): SyncScheduleInspection {
    this.assertProcessName(processName);
    return this.persistence.inspectSyncSchedule({
      processName,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }

  public enable(
    processName: string,
    options: SyncScheduleEnableOptions = {},
  ): SyncScheduleInspection {
    this.assertProcessName(processName);
    this.persistence.enableSyncSchedule({
      processName,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    return this.inspect(processName, options);
  }

  public disable(processName: string): SyncScheduleInspection {
    this.assertProcessName(processName);
    this.persistence.disableSyncSchedule({ processName });
    return this.inspect(processName);
  }

  public runNow(
    processName: string,
    options: SyncScheduleRunNowOptions = {},
  ): AcceptedManualSyncRunRequest {
    this.assertProcessName(processName);
    const result = this.persistence.requestManualSyncRun({
      processName,
      ...(options.now === undefined ? {} : { requestedAt: options.now }),
    });
    if (!result.accepted) {
      throw new Error(this.rejectionMessage(result));
    }
    return result;
  }

  private assertProcessName(processName: string): void {
    if (processName.trim().length === 0) {
      throw new Error('Sync process name is required');
    }
  }

  private rejectionMessage(result: ManualSyncRunRequest): string {
    if (result.accepted) {
      return '';
    }
    switch (result.reason) {
      case 'SCHEDULE_NOT_REGISTERED':
        return `Sync Schedule ${result.processName} is not registered`;
      case 'SCHEDULE_DISABLED':
        return `Sync Schedule ${result.processName} is disabled; enable it ` +
          'before requesting a run';
      case 'BOOTSTRAP_REQUIRED':
        return `Sync Schedule ${result.processName} is gated by Bootstrap; ` +
          'complete Bootstrap before requesting a run';
      case 'ACTIVE_RUN':
        return `Sync Schedule ${result.processName} already has active ` +
          `Sync Run ${result.activeRunId}`;
      case 'OCCURRENCE_EXISTS':
        return `A Sync Run already exists for the requested occurrence: ` +
          result.existingRunId;
    }
  }
}
