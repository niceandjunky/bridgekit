// SPDX-License-Identifier: Apache-2.0
import type {
  AcceptedManualSyncRunRequest,
  ManualSyncRunRequest,
  SyncPersistenceModule,
  SyncScheduleInspection,
} from '../contracts/sync-persistence.js';
import { z } from 'zod';

export interface SyncScheduleOptions {
  now?: Date;
}

const syncProcessNameSchema = z.string().trim().min(
  1,
  'Sync process name is required',
);

export class SyncScheduleOperatorService {
  public constructor(private readonly persistence: SyncPersistenceModule) {}

  public inspect(
    processName: string,
    options: SyncScheduleOptions = {},
  ): SyncScheduleInspection {
    const selectedProcess = syncProcessNameSchema.parse(processName);
    return this.persistence.inspectSyncSchedule({
      processName: selectedProcess,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
  }

  public enable(
    processName: string,
    options: SyncScheduleOptions = {},
  ): SyncScheduleInspection {
    const selectedProcess = syncProcessNameSchema.parse(processName);
    this.persistence.enableSyncSchedule({
      processName: selectedProcess,
      ...(options.now === undefined ? {} : { now: options.now }),
    });
    return this.inspect(selectedProcess, options);
  }

  public disable(processName: string): SyncScheduleInspection {
    const selectedProcess = syncProcessNameSchema.parse(processName);
    this.persistence.disableSyncSchedule({ processName: selectedProcess });
    return this.inspect(selectedProcess);
  }

  public runNow(
    processName: string,
    options: SyncScheduleOptions = {},
  ): AcceptedManualSyncRunRequest {
    const selectedProcess = syncProcessNameSchema.parse(processName);
    const result = this.persistence.requestManualSyncRun({
      processName: selectedProcess,
      ...(options.now === undefined ? {} : { requestedAt: options.now }),
    });
    if (!result.accepted) {
      throw new Error(this.rejectionMessage(result));
    }
    return result;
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
