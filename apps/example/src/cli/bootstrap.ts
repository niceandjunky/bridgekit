// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  openSyncPersistence,
  SyncBootstrapOperatorService,
  SyncScheduleOperatorService,
  type SyncBootstrapCases,
  type BootstrapMappingDecisionResult,
  type SyncBootstrapOperatorActivation,
  type SyncBootstrapRefresh,
  type SyncBootstrapStatus,
  type SyncScheduleInspection,
} from '@niceandjunky/bridgekit-engine';
import {
  validateAppSqliteConnection,
  validateSystemConfigs,
} from '../env.js';
import {
  bridgekitSystemRegistry,
} from '../systems/contribution.js';
import {
  personEmployeeEntityPersistence,
} from '../systems/app/entity-persistence.js';
import {
  getPersonEmployeeRegistry,
} from '../systems/contracts/person-employee.registry.js';
import {
  createSyncBootstrapRefreshProcess,
} from '../systems/bootstrap-process.js';
import {
  createEmployeeBootstrapActivationContribution,
} from '../systems/app/sync/employee-bootstrap.js';

const selectedRunOptionsSchema = z.object({
  bootstrapRunId: z.string().trim().min(1).optional(),
  revision: z.string().trim().min(1).optional(),
});
const reviewCliFields = {
  expectedSourcePollingRunId: z.string().trim().min(1),
  expectedTargetPollingRunId: z.string().trim().min(1),
  reviewer: z.string().trim(),
  reason: z.string().trim(),
};
const validateReviewIdentity = (
  input: { reviewer: string; reason: string },
  context: z.RefinementCtx,
) => {
  if (input.reviewer.length === 0 || input.reason.length === 0) {
    context.addIssue({
      code: 'custom',
      message: 'Bootstrap review requires a reviewer and reason',
    });
  }
};
const pairingReviewCliSchema = z.object({
  ...reviewCliFields,
  sourceSystemRecordId: z.string().trim().min(1),
  targetSystemRecordId: z.string().trim().min(1),
}).superRefine(validateReviewIdentity);
const classificationReviewCliSchema = z.object({
  ...reviewCliFields,
  targetSystemRecordId: z.string().trim().min(1),
  classification: z.literal('UNMANAGED'),
}).superRefine(validateReviewIdentity);
const activationCliSchema = z.object({
  ...reviewCliFields,
  maximumSnapshotAgeMs: z.string().trim()
    .regex(/^\d+$/, 'Maximum snapshot age must be a non-negative integer')
    .transform(Number)
    .refine(Number.isSafeInteger, 'Maximum snapshot age is too large'),
}).superRefine(validateReviewIdentity);

export interface BootstrapCliIo {
  out(text: string): void;
  error(text: string): void;
}

const USAGE = [
  'Usage: sync schedule (inspect | enable | disable | run-now) ' +
    '--process <name> [--json]',
  '       sync schedule disable --process <name> --confirm [--json]',
  '       sync bootstrap (status | cases) --process <name> ' +
    '[--bootstrap-run-id <id>] [--json]',
  '       sync bootstrap refresh --process <name> (--source | --target) ' +
    '[--bootstrap-run-id <id>] [--json]',
  '       sync bootstrap apply --process <name> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --maximum-snapshot-age-ms <ms> ' +
    '--reviewer <identity> --reason <text> --confirm ' +
    '[--revision <revision>] ' +
    '[--bootstrap-run-id <id>] [--json]',
  '       sync bootstrap approve --process <name> ' +
    '--source-system-record-id <id> ' +
    '--target-system-record-id <id> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--revision <revision>] [--json]',
  '       sync bootstrap reject --process <name> ' +
    '--source-system-record-id <id> ' +
    '--target-system-record-id <id> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--revision <revision>] [--json]',
  '       sync bootstrap classify --process <name> ' +
    '--target-system-record-id <id> ' +
    '--classification UNMANAGED --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--revision <revision>] [--json]',
  '',
  'Schedule commands inspect, enable, disable, or durably request work for ' +
    'the explicitly named registered process.',
  'Bootstrap commands require the same explicit process name. Without ' +
    '--bootstrap-run-id, the latest run for that process is selected.',
].join('\n');

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveAppDatabaseOptions(
  environment: Readonly<Record<string, string | undefined>>,
): {
  driver: 'sqlite';
  connection: string;
} {
  const connection = validateAppSqliteConnection(environment);
  if (connection.connectionString === ':memory:') {
    throw new Error(
      'APP_CONNECTION_STRING points at an in-memory database, which ' +
        'cannot be inspected; use the SQLite file the engine writes to',
    );
  }
  return {
    driver: 'sqlite',
    connection: connection.connectionString,
  };
}

function formatBootstrapStatus(status: SyncBootstrapStatus): string {
  const lines = [
    `Bootstrap run ${status.bootstrapRunId}`,
    `  Revision:         ${status.revision}`,
    `  Process:          ${status.processName}`,
    `  Phase:            ${status.phase}`,
    `  Sync run:         ${status.syncRunId}`,
    `  Started at:       ${status.startedAt}`,
    `  Completed at:     ${status.completedAt ?? '(not completed)'}`,
    `  Source snapshot:  ${status.sourceSnapshotId ?? '(none)'}` +
      ` (${status.sourceSystemId})`,
    `  Target snapshot:  ${status.targetSnapshotId ?? '(none)'}` +
      ` (${status.targetSystemId})`,
    `  Review cases:     ${status.reviewCounts.current} current ` +
      `(${status.reviewCounts.open} open, ` +
      `${status.reviewCounts.resolved} resolved)`,
  ];
  lines.push(
    `  Bootstrap delivery: ${status.deliveryStatus ?? '(not activated)'}`,
  );
  if (status.errorMessage !== undefined) {
    lines.push(`  Error:            ${status.errorMessage}`);
  }
  if (status.schedule.registered) {
    const wasEnabled = status.schedule.wasEnabledBeforeBootstrap;
    lines.push(
      `  Schedule:         ${status.schedule.enabled === true
        ? 'enabled'
        : 'disabled'}` +
        (wasEnabled === undefined
          ? ''
          : ` (enabled before Bootstrap: ${wasEnabled ? 'yes' : 'no'})`),
      `  Next due at:      ${status.schedule.nextDueAt ?? '(unknown)'}`,
    );
  } else {
    lines.push('  Schedule:         (not registered)');
  }
  return lines.join('\n');
}

function formatBootstrapCases(result: SyncBootstrapCases): string {
  if (result.cases.length === 0) {
    return [
      `No current review cases for Bootstrap run ${result.bootstrapRunId}`,
      `  Revision:         ${result.revision}`,
    ].join('\n');
  }
  const lines = [
    `Review cases for Bootstrap run ${result.bootstrapRunId} ` +
      `(${result.cases.length} current)`,
    `  Revision:         ${result.revision}`,
  ];
  for (const reviewCase of result.cases) {
    lines.push(
      `- ${reviewCase.caseId} [${reviewCase.state}] ` +
        `${reviewCase.systemId}/${reviewCase.externalId}`,
      `    Reason:      ${reviewCase.reason}`,
      `    Outcome:     ${reviewCase.outcome ?? '(none)'}`,
      `    Candidates:  ${reviewCase.candidateRecordIds.length === 0
        ? '(none)'
        : reviewCase.candidateRecordIds.join(', ')}`,
      `    Snapshot:    ${reviewCase.snapshotStatus}`,
      `    Proposal:    ${reviewCase.proposalKind}`,
    );
  }
  return lines.join('\n');
}

function formatBootstrapRefresh(result: SyncBootstrapRefresh): string {
  const sourceArrow =
    `${result.before.sourceSnapshotId ?? '(none)'} -> ` +
    `${result.after.sourceSnapshotId ?? '(none)'}`;
  const targetArrow =
    `${result.before.targetSnapshotId ?? '(none)'} -> ` +
    `${result.after.targetSnapshotId ?? '(none)'}`;
  return [
    `Bootstrap refresh ${result.snapshot} for ${result.bootstrapRunId}`,
    `  Phase:            ${result.before.phase} -> ${result.after.phase}`,
    `  Source snapshot:  ${sourceArrow}`,
    `  Target snapshot:  ${targetArrow}`,
    '  Outcomes:',
    `    Total: ${result.outcomes.total}`,
    `    Auto matches: ${result.outcomes.autoMatches}`,
    `    Planned creates: ${result.outcomes.plannedCreates}`,
    `    Unmanaged: ${result.outcomes.unmanaged}`,
    `    Pending review: ${result.outcomes.pendingManualReview}`,
    formatBootstrapCases(result.cases),
  ].join('\n');
}

function formatBootstrapActivation(
  result: SyncBootstrapOperatorActivation,
): string {
  return [
    `Bootstrap run ${result.bootstrapRunId}`,
    `  Source snapshot:  ${result.sourcePollingRunId}`,
    `  Target snapshot:  ${result.targetPollingRunId}`,
    `  Trigger ID:       ${result.triggerId}`,
    `  Action count:     ${result.actionCount}`,
    `  Bootstrap delivery: ${result.deliveryStatus}`,
    `  Schedule enabled: ${result.schedule.registered
      ? result.schedule.enabled === true ? 'yes' : 'no'
      : '(not registered)'}`,
    `  Next due at:      ${result.schedule.nextDueAt ?? '(unknown)'}`,
  ].join('\n');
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

function emitSuccess(
  io: BootstrapCliIo,
  json: boolean,
  command: string,
  processName: string,
  result: unknown,
  human: string,
): void {
  io.out(json
    ? JSON.stringify({ ok: true, command, processName, result })
    : human);
}

function emitFailure(
  io: BootstrapCliIo,
  json: boolean,
  error: unknown,
  command?: string,
): void {
  const message = errorMessage(error);
  io.error(json
    ? JSON.stringify({
        ok: false,
        ...(command === undefined ? {} : { command }),
        error: message,
      })
    : message);
  if (!json) {
    io.error(USAGE);
  }
}

function refreshSystemRegistry(snapshot: 'source' | 'target') {
  const systemName = snapshot === 'source' ? 'hr' : 'learning';
  const app = bridgekitSystemRegistry.app;
  const selectedSystem = bridgekitSystemRegistry[systemName];
  if (app === undefined || selectedSystem === undefined) {
    throw new Error(
      `Bootstrap refresh registry is missing app or ${systemName}`,
    );
  }
  return {
    app,
    [systemName]: selectedSystem,
  };
}

export async function runSyncCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: BootstrapCliIo,
): Promise<number> {
  let group: string | undefined;
  let command: string | undefined;
  let processName: string | undefined;
  let bootstrapRunId: string | undefined;
  let revision: string | undefined;
  let refreshSource: boolean;
  let refreshTarget: boolean;
  let sourceSystemRecordId: string | undefined;
  let targetSystemRecordId: string | undefined;
  let reviewer: string | undefined;
  let reason: string | undefined;
  let classification: string | undefined;
  let sourceSnapshotId: string | undefined;
  let targetSnapshotId: string | undefined;
  let maximumSnapshotAgeMs: string | undefined;
  let confirmApply: boolean;
  let jsonOutput = argv.includes('--json');
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: {
        'bootstrap-run-id': { type: 'string' },
        revision: { type: 'string' },
        source: { type: 'boolean' },
        target: { type: 'boolean' },
        'source-system-record-id': { type: 'string' },
        'target-system-record-id': { type: 'string' },
        'source-snapshot-id': { type: 'string' },
        'target-snapshot-id': { type: 'string' },
        'maximum-snapshot-age-ms': { type: 'string' },
        confirm: { type: 'boolean' },
        reviewer: { type: 'string' },
        reason: { type: 'string' },
        classification: { type: 'string' },
        process: { type: 'string' },
        json: { type: 'boolean' },
      },
      allowPositionals: true,
    });
    group = parsed.positionals[0];
    command = parsed.positionals[1];
    if (parsed.positionals.length > 2) {
      throw new Error(`Unexpected argument: ${parsed.positionals[2]}`);
    }
    processName = parsed.values.process;
    jsonOutput = parsed.values.json === true;
    bootstrapRunId = parsed.values['bootstrap-run-id'];
    revision = parsed.values.revision;
    refreshSource = parsed.values.source === true;
    refreshTarget = parsed.values.target === true;
    sourceSystemRecordId = parsed.values['source-system-record-id'];
    targetSystemRecordId = parsed.values['target-system-record-id'];
    sourceSnapshotId = parsed.values['source-snapshot-id'];
    targetSnapshotId = parsed.values['target-snapshot-id'];
    maximumSnapshotAgeMs = parsed.values['maximum-snapshot-age-ms'];
    confirmApply = parsed.values.confirm === true;
    reviewer = parsed.values.reviewer;
    reason = parsed.values.reason;
    classification = parsed.values.classification;
  } catch (error) {
    emitFailure(io, jsonOutput, error);
    return 1;
  }
  if (group !== 'schedule' && group !== 'bootstrap') {
    emitFailure(
      io,
      jsonOutput,
      group === undefined
        ? 'A schedule or bootstrap command group is required'
        : `Unknown command group: ${group}; expected schedule or bootstrap`,
    );
    return 1;
  }
  const validCommands = group === 'schedule'
    ? ['inspect', 'enable', 'disable', 'run-now']
    : [
        'status', 'cases', 'refresh', 'apply', 'approve', 'reject',
        'classify',
      ];
  if (command === undefined || !validCommands.includes(command)) {
    emitFailure(
      io,
      jsonOutput,
      command === undefined
        ? `A ${group} command is required`
        : `Unknown ${group} command: ${command}`,
    );
    return 1;
  }
  const selectedProcess = processName?.trim();
  if (selectedProcess === undefined || selectedProcess.length === 0) {
    emitFailure(
      io,
      jsonOutput,
      `sync ${group} ${command} requires --process <name>`,
    );
    return 1;
  }
  const commandName = `${group} ${command}`;
  if (group === 'bootstrap' && command === 'apply' && !confirmApply) {
    emitFailure(io, jsonOutput, 'bootstrap apply requires --confirm');
    return 1;
  }
  if (group === 'schedule' && command === 'disable' && !confirmApply) {
    emitFailure(io, jsonOutput, 'schedule disable requires --confirm');
    return 1;
  }
  if (group === 'bootstrap' &&
      command === 'refresh' &&
      refreshSource === refreshTarget) {
    emitFailure(
      io,
      jsonOutput,
      'bootstrap refresh requires exactly one of --source or --target',
    );
    return 1;
  }

  try {
    const appDatabaseOptions = resolveAppDatabaseOptions(environment);
    if (group === 'schedule') {
      const persistence = openSyncPersistence({
        ...appDatabaseOptions,
        readonly: command === 'inspect',
      });
      try {
        const service = new SyncScheduleOperatorService(persistence);
        if (command === 'inspect') {
          const result = service.inspect(selectedProcess);
          emitSuccess(
            io,
            jsonOutput,
            commandName,
            selectedProcess,
            result,
            formatScheduleInspection(result),
          );
          return 0;
        }
        if (command === 'enable') {
          const result = service.enable(selectedProcess);
          emitSuccess(
            io,
            jsonOutput,
            commandName,
            selectedProcess,
            result,
            formatScheduleInspection(result),
          );
          return 0;
        }
        if (command === 'disable') {
          const result = service.disable(selectedProcess);
          emitSuccess(
            io,
            jsonOutput,
            commandName,
            selectedProcess,
            result,
            formatScheduleInspection(result),
          );
          return 0;
        }
        const result = service.runNow(selectedProcess);
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          result,
          `Accepted Sync Run ${result.runId}\n` +
            `  Trigger:      ${result.triggerId}\n` +
            `  Occurrence:   ${result.scheduledOccurrenceAt}`,
        );
        return 0;
      } finally {
        persistence.close();
      }
    }
    const selectedRun = selectedRunOptionsSchema.parse({
      bootstrapRunId,
      revision,
    });
    const selectedRunOptions = selectedRun.bootstrapRunId === undefined
      ? {}
      : { bootstrapRunId: selectedRun.bootstrapRunId };
    const selectedCommandOptions = {
      ...selectedRunOptions,
      ...(selectedRun.revision === undefined
        ? {}
        : { expectedRevision: selectedRun.revision }),
    };
    if (command === 'apply') {
      const input = activationCliSchema.parse({
        expectedSourcePollingRunId: sourceSnapshotId,
        expectedTargetPollingRunId: targetSnapshotId,
        maximumSnapshotAgeMs,
        reviewer,
        reason,
      });
      const persistence = openSyncPersistence(
        {
          ...appDatabaseOptions,
          entityPersistence: personEmployeeEntityPersistence,
        },
        getPersonEmployeeRegistry(),
        (context) => ({
          bootstrapActivation:
            createEmployeeBootstrapActivationContribution(context),
        }),
      );
      try {
        const service = new SyncBootstrapOperatorService(persistence);
        const result = service.activate(
          selectedProcess,
          input,
          selectedCommandOptions,
        );
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          result,
          formatBootstrapActivation(result),
        );
        return 0;
      } finally {
        persistence.close();
      }
    }
    if (command === 'approve' ||
        command === 'reject' ||
        command === 'classify') {
      const parsedReview = command === 'classify'
        ? {
            kind: 'classification' as const,
            input: classificationReviewCliSchema.parse({
              expectedSourcePollingRunId: sourceSnapshotId,
              expectedTargetPollingRunId: targetSnapshotId,
              targetSystemRecordId,
              classification,
              reviewer,
              reason,
            }),
          }
        : {
            kind: 'pairing' as const,
            input: pairingReviewCliSchema.parse({
              expectedSourcePollingRunId: sourceSnapshotId,
              expectedTargetPollingRunId: targetSnapshotId,
              sourceSystemRecordId,
              targetSystemRecordId,
              reviewer,
              reason,
            }),
          };
      const persistence = openSyncPersistence(
        {
          ...appDatabaseOptions,
          entityPersistence: personEmployeeEntityPersistence,
        },
        getPersonEmployeeRegistry(),
      );
      try {
        const service = new SyncBootstrapOperatorService(persistence);
        let bootstrapRunIdAfterReview: string;
        let reviewResult: BootstrapMappingDecisionResult | undefined;
        if (parsedReview.kind === 'classification') {
          const input = parsedReview.input;
          service.classifyTargetOnly(
            selectedProcess,
            input,
            selectedCommandOptions,
          );
          const status = service.getStatus(
            selectedProcess,
            selectedRunOptions,
          );
          bootstrapRunIdAfterReview = status.bootstrapRunId;
        } else {
          const input = parsedReview.input;
          reviewResult = command === 'approve'
            ? service.approvePairing(
                selectedProcess,
                input,
                selectedCommandOptions,
              )
            : service.rejectPairing(
                selectedProcess,
                input,
                selectedCommandOptions,
              );
          bootstrapRunIdAfterReview = service.getStatus(
            selectedProcess,
            selectedRunOptions,
          ).bootstrapRunId;
        }
        const status = service.getStatus(selectedProcess, {
          bootstrapRunId: bootstrapRunIdAfterReview,
        });
        const cases = service.listCases(selectedProcess, {
          bootstrapRunId: bootstrapRunIdAfterReview,
        });
        const humanLines = parsedReview.kind === 'classification'
          ? [
              `Classified target-only record ` +
                `${parsedReview.input.targetSystemRecordId} as UNMANAGED`,
              formatBootstrapStatus(status),
              formatBootstrapCases(cases),
            ]
          : [
              `${command === 'approve' ? 'Approved' : 'Rejected'} pairing ` +
                `${parsedReview.input.sourceSystemRecordId} -> ` +
                parsedReview.input.targetSystemRecordId,
                ...(reviewResult === undefined
                  ? []
                  : reviewResult.remainingPairings.map((pairing) =>
                      `Pairing decision required: ` +
                        `${pairing.sourceSystemRecordId} -> ` +
                        pairing.targetSystemRecordId)),
              formatBootstrapStatus(status),
              formatBootstrapCases(cases),
            ];
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          {
            review: parsedReview.input,
            ...(reviewResult === undefined ? {} : { reviewResult }),
            status,
            cases,
          },
          humanLines.join('\n'),
        );
        return 0;
      } finally {
        persistence.close();
      }
    }
    if (command === 'refresh') {
      const snapshot = refreshSource ? 'source' : 'target';
      const connections = validateSystemConfigs(
        environment,
        refreshSystemRegistry(snapshot),
      );
      const persistence = openSyncPersistence(
        {
          ...appDatabaseOptions,
          entityPersistence: personEmployeeEntityPersistence,
        },
        getPersonEmployeeRegistry(),
        (operator) => ({
          bootstrapRefresh: createSyncBootstrapRefreshProcess(
            operator,
            connections,
          ),
        }),
      );
      try {
        const service = new SyncBootstrapOperatorService(persistence);
        const result = await service.refresh(
          selectedProcess,
          snapshot,
          selectedRunOptions,
        );
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          result,
          formatBootstrapRefresh(result),
        );
        return 0;
      } finally {
        persistence.close();
      }
    }
    const persistence = openSyncPersistence(
      {
        ...appDatabaseOptions,
        readonly: true,
        entityPersistence: personEmployeeEntityPersistence,
      },
      getPersonEmployeeRegistry(),
    );
    try {
      const service = new SyncBootstrapOperatorService(persistence);
      if (command === 'status') {
        const result = service.getStatus(
          selectedProcess,
          selectedRunOptions,
        );
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          result,
          formatBootstrapStatus(result),
        );
      } else {
        const result = service.listCases(
          selectedProcess,
          selectedRunOptions,
        );
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          result,
          formatBootstrapCases(result),
        );
      }
      return 0;
    } finally {
      persistence.close();
    }
  } catch (error) {
    emitFailure(
      io,
      jsonOutput,
      `${commandName} failed: ${errorMessage(error)}`,
      commandName,
    );
    return 1;
  }
}

const executedScript = process.argv[1];
if (executedScript !== undefined &&
    import.meta.url === pathToFileURL(realpathSync(executedScript)).href) {
  void runSyncCli(process.argv.slice(2), process.env, {
    out: (text) => process.stdout.write(`${text}\n`),
    error: (text) => process.stderr.write(`${text}\n`),
  }).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
