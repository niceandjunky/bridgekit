// SPDX-License-Identifier: Apache-2.0
import {
  openSyncPersistence,
  type ManualSyncRunRequest,
  type PersistedSyncBootstrapRun,
  type DatabaseSystemConnection,
  type SyncScheduleInspection,
} from '@niceandjunky/bridgekit-engine';
import { z } from 'zod';
import {
  formatBootstrapStartCommand,
} from './bootstrap-start-guidance.js';

export type SyncScheduleCommand =
  | 'inspect'
  | 'enable'
  | 'disable'
  | 'run-now';

export interface SyncScheduleCommandInput {
  command: string;
  processName: string;
  appDatabase: {
    driver: DatabaseSystemConnection['type'];
    connection: string;
    databaseConfiguration?: DatabaseSystemConnection;
    sessionModule?: string;
  };
  confirmed: boolean;
}

export interface SyncScheduleCommandOutput {
  result: unknown;
  human: string;
}

type PresentedSyncScheduleInspection = SyncScheduleInspection & {
  bootstrapGate: SyncScheduleInspection['bootstrapGate'] & {
    phase?: 'AWAITING_START';
    bootstrapRunId?: string;
    guidance?: {
      action: 'START';
      command: string;
    };
  };
};

export async function assertSyncProcessRegistered(
  appDatabase: SyncScheduleCommandInput['appDatabase'],
  processName: string,
): Promise<void> {
  const persistence = await openSyncPersistence({
    ...appDatabase,
    readonly: true,
  });
  try {
    await persistence.inspectSyncSchedule({ processName });
  } finally {
    await persistence.close();
  }
}

export async function executeSyncScheduleCommand(
  input: SyncScheduleCommandInput,
): Promise<SyncScheduleCommandOutput> {
  const command = z.enum(['inspect', 'enable', 'disable', 'run-now'])
    .parse(input.command) satisfies SyncScheduleCommand;
  if (command === 'disable') {
    z.literal(true, {
      error: 'schedule disable requires --confirm',
    }).parse(input.confirmed);
  }
  const persistence = await openSyncPersistence({
    ...input.appDatabase,
    readonly: command === 'inspect',
  });
  try {
    if (command === 'run-now') {
      const result = await persistence.requestManualSyncRun({
        processName: input.processName,
      });
      if (!result.accepted) {
        throw new Error(formatScheduleRejection(result));
      }
      return {
        result,
        human: [
          `Accepted Sync Run ${result.runId}`,
          `  Trigger:      ${result.triggerId}`,
          `  Occurrence:   ${result.scheduledOccurrenceAt}`,
        ].join('\n'),
      };
    }
    if (command === 'enable') {
      await persistence.enableSyncSchedule({ processName: input.processName });
    } else if (command === 'disable') {
      await persistence.disableSyncSchedule({ processName: input.processName });
    }
    const inspection = await persistence.inspectSyncSchedule({
      processName: input.processName,
    });
    const latestBootstrap = await persistence.getLatestBootstrapRun(
      input.processName,
    );
    const result = presentScheduleInspection(
      inspection,
      latestBootstrap,
    );
    return {
      result,
      human: formatScheduleInspection(result),
    };
  } finally {
    await persistence.close();
  }
}

function formatScheduleRejection(result: ManualSyncRunRequest): string {
  if (result.accepted) return '';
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

function presentScheduleInspection(
  inspection: SyncScheduleInspection,
  latestBootstrap: PersistedSyncBootstrapRun | undefined,
): PresentedSyncScheduleInspection {
  if (latestBootstrap?.status !== 'AWAITING_START') return inspection;
  const command = formatBootstrapStartCommand(
    inspection.processName,
    latestBootstrap.id,
  );
  return {
    ...inspection,
    bootstrapGate: {
      ...inspection.bootstrapGate,
      phase: 'AWAITING_START',
      bootstrapRunId: latestBootstrap.id,
      guidance: {
        action: 'START',
        command,
      },
    },
  };
}

function formatScheduleInspection(
  result: PresentedSyncScheduleInspection,
): string {
  const recurrence = result.recurrence.type === 'hourly'
    ? `hourly at minute ${result.recurrence.minute}`
    : `daily at ${result.recurrence.localTime}`;
  const lines = [
    `Sync Schedule ${result.processName}`,
    `  Enabled:          ${result.enabled ? 'yes' : 'no'}`,
    `  Recurrence:       ${recurrence} (${result.timeZone})`,
    `  Due:              ${result.due ? 'yes' : 'no'}`,
    `  Next due at:      ${result.nextDueAt}`,
    `  Active Sync Run:  ${result.activeRunId ?? '(none)'}`,
    `  Bootstrap gate:   ${result.bootstrapGate.required
      ? `${result.bootstrapGate.policy} (required)`
      : `${result.bootstrapGate.policy} (clear)`}`,
  ];
  if (result.bootstrapGate.guidance !== undefined) {
    lines.push(
      `  Bootstrap phase:  ${result.bootstrapGate.phase}`,
      `  Operator action:  ${result.bootstrapGate.guidance.command}`,
    );
  }
  return lines.join('\n');
}
