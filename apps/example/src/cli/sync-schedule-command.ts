// SPDX-License-Identifier: Apache-2.0
import {
  openSyncPersistence,
  SyncScheduleOperatorService,
  type SyncScheduleInspection,
} from '@niceandjunky/bridgekit-engine';
import { z } from 'zod';

export type SyncScheduleCommand =
  | 'inspect'
  | 'enable'
  | 'disable'
  | 'run-now';

export interface SyncScheduleCommandInput {
  command: string;
  processName: string;
  appDatabase: {
    driver: 'sqlite';
    connection: string;
  };
  confirmed: boolean;
}

export interface SyncScheduleCommandOutput {
  result: unknown;
  human: string;
}

export function assertSyncProcessRegistered(
  appDatabase: SyncScheduleCommandInput['appDatabase'],
  processName: string,
): void {
  const persistence = openSyncPersistence({
    ...appDatabase,
    readonly: true,
  });
  try {
    new SyncScheduleOperatorService(persistence).inspect(processName);
  } finally {
    persistence.close();
  }
}

export function executeSyncScheduleCommand(
  input: SyncScheduleCommandInput,
): SyncScheduleCommandOutput {
  const command = z.enum(['inspect', 'enable', 'disable', 'run-now'])
    .parse(input.command) satisfies SyncScheduleCommand;
  if (command === 'disable') {
    z.literal(true, {
      error: 'schedule disable requires --confirm',
    }).parse(input.confirmed);
  }
  const persistence = openSyncPersistence({
    ...input.appDatabase,
    readonly: command === 'inspect',
  });
  try {
    const operator = new SyncScheduleOperatorService(persistence);
    if (command === 'run-now') {
      const result = operator.runNow(input.processName);
      return {
        result,
        human: [
          `Accepted Sync Run ${result.runId}`,
          `  Trigger:      ${result.triggerId}`,
          `  Occurrence:   ${result.scheduledOccurrenceAt}`,
        ].join('\n'),
      };
    }
    const result = command === 'enable'
      ? operator.enable(input.processName)
      : command === 'disable'
        ? operator.disable(input.processName)
        : operator.inspect(input.processName);
    return {
      result,
      human: formatScheduleInspection(result),
    };
  } finally {
    persistence.close();
  }
}

function formatScheduleInspection(result: SyncScheduleInspection): string {
  const recurrence = result.recurrence.type === 'hourly'
    ? `hourly at minute ${result.recurrence.minute}`
    : `daily at ${result.recurrence.localTime}`;
  return [
    `Sync Schedule ${result.processName}`,
    `  Enabled:          ${result.enabled ? 'yes' : 'no'}`,
    `  Recurrence:       ${recurrence} (${result.timeZone})`,
    `  Due:              ${result.due ? 'yes' : 'no'}`,
    `  Next due at:      ${result.nextDueAt}`,
    `  Active Sync Run:  ${result.activeRunId ?? '(none)'}`,
    `  Bootstrap gate:   ${result.bootstrapGate.required
      ? `${result.bootstrapGate.policy} (required)`
      : `${result.bootstrapGate.policy} (clear)`}`,
  ].join('\n');
}
