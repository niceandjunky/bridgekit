// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  openSyncPersistence,
  SyncBootstrapOperatorService,
  type SyncBootstrapCases,
  type BootstrapMappingDecisionResult,
  type SyncBootstrapCommandFailure,
  type SyncBootstrapOperatorActivation,
  type SyncBootstrapOperatorCommand,
  type SyncBootstrapOperatorPersistenceGateway,
  type SyncBootstrapOperatorPersistenceRequirement,
  type SyncPersistenceContributionsProvider,
  type SyncBootstrapProposalAcceptance,
  type SyncBootstrapRefresh,
  type SyncBootstrapStatus,
} from '@niceandjunky/bridgekit-engine';
import {
  type DatabaseSystemConfig,
  validateAppDatabaseConnection,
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
import {
  assertSyncProcessRegistered,
  executeSyncScheduleCommand,
} from './sync-schedule-command.js';
import {
  formatBootstrapStartCommand,
  formatBootstrapStatusCommand,
} from './bootstrap-start-guidance.js';

const selectedRunOptionsSchema = z.object({
  bootstrapRunId: z.string().optional(),
  revision: z.string().optional(),
});
const reviewCliFields = {
  expectedSourcePollingRunId: z.string(),
  expectedTargetPollingRunId: z.string(),
  reviewer: z.string(),
  reason: z.string(),
};
const pairingReviewCliSchema = z.object({
  ...reviewCliFields,
  sourceSystemRecordId: z.string(),
  targetSystemRecordId: z.string(),
});
const classificationReviewCliSchema = z.object({
  ...reviewCliFields,
  targetSystemRecordId: z.string(),
  classification: z.literal('UNMANAGED'),
});
const proposalAcceptanceCliSchema = z.object({
  ...reviewCliFields,
});
const activationCliSchema = z.object({
  ...reviewCliFields,
  maximumSnapshotAgeMs: z.string().trim()
    .regex(/^\d+$/, 'Maximum snapshot age must be a non-negative integer')
    .transform(Number)
    .refine(Number.isSafeInteger, 'Maximum snapshot age is too large'),
});
const processArgumentSchema = z.preprocess(
  (value) => value ?? '',
  z.string().trim().min(1, 'Every sync command requires --process <name>'),
);
const syncCliRouteSchema = z.discriminatedUnion('group', [
  z.object({
    group: z.literal('schedule'),
    command: z.enum(['inspect', 'enable', 'disable', 'run-now']),
    process: processArgumentSchema,
  }),
  z.object({
    group: z.literal('bootstrap'),
    command: z.enum([
      'status', 'start', 'cases', 'refresh', 'apply', 'approve', 'reject',
      'classify', 'approve-all',
    ]),
    process: processArgumentSchema,
  }),
]);

export interface SyncCliIo {
  out(text: string): void;
  error(text: string): void;
}

const USAGE = [
  'Usage: sync schedule (inspect | enable | disable | run-now) ' +
    '--process <name> [--json]',
  '       sync schedule disable --process <name> --confirm [--json]',
  '       sync bootstrap (status | cases) --process <name> ' +
    '[--bootstrap-run-id <id>] [--json]',
  '       sync bootstrap start --process <name> ' +
    '[--bootstrap-run-id <id>] [--revision <revision>] [--json]',
  '       sync bootstrap refresh --process <name> (--source | --target) ' +
    '[--bootstrap-run-id <id>] [--revision <revision>] [--json]',
  '       sync bootstrap apply --process <name> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --maximum-snapshot-age-ms <ms> ' +
    '--reviewer <identity> --reason <text> --confirm ' +
    '[--revision <revision>] ' +
    '[--bootstrap-run-id <id>] [--json]',
  '       sync bootstrap approve --process <name> ' +
    '--source-system-record-id <id> ' +
    '--target-system-record-id <id> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--bootstrap-run-id <id>] [--revision <revision>] [--json]',
  '       sync bootstrap reject --process <name> ' +
    '--source-system-record-id <id> ' +
    '--target-system-record-id <id> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--bootstrap-run-id <id>] [--revision <revision>] [--json]',
  '       sync bootstrap classify --process <name> ' +
    '--target-system-record-id <id> ' +
    '--classification UNMANAGED --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--bootstrap-run-id <id>] [--revision <revision>] [--json]',
  '       sync bootstrap approve-all --process <name> ' +
    '--source-snapshot-id <id> --target-snapshot-id <id> ' +
    '--reviewer <identity> --reason <text> ' +
    '[--bootstrap-run-id <id>] [--revision <revision>] [--json]',
  '',
  'Schedule commands inspect, enable, disable, or durably request work for ' +
    'the explicitly named registered process.',
  'Bootstrap commands require the same explicit process name. Without ' +
    '--bootstrap-run-id, the latest run for that process is selected.',
].join('\n');

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

class SyncBootstrapCliCommandError extends Error {
  public override readonly name = 'SyncBootstrapCliCommandError';

  public constructor(public readonly outcome: SyncBootstrapCommandFailure) {
    super(outcome.message);
  }
}

function resolveAppDatabaseOptions(
  environment: Readonly<Record<string, string | undefined>>,
): {
  driver: DatabaseSystemConfig['type'];
  connection: string;
  databaseConfiguration: DatabaseSystemConfig;
  sessionModule: string;
} {
  const connection = validateAppDatabaseConnection(environment);
  if (
    connection.type === 'sqlite' &&
    connection.connectionString === ':memory:'
  ) {
    throw new Error(
      'APP_CONNECTION_STRING points at an in-memory database, which ' +
        'cannot be inspected; use the SQLite file the engine writes to',
    );
  }
  return {
    driver: connection.type,
    connection: connection.connectionString,
    databaseConfiguration: connection,
    sessionModule: '@niceandjunky/bridgekit-baseline',
  };
}

type BootstrapStatusGuidance =
  | {
      action: 'START';
      command: string;
    }
  | {
      action: 'WAIT_FOR_WORKER';
      message: string;
      transitionComplete: true;
      workerOwnsPolling: true;
      inlinePolling: false;
      command: string;
      nextPhases: readonly [
        'AWAITING_REVIEW',
        'AWAITING_ACTIVATION',
        'FAILED',
      ];
    };

type PresentedBootstrapStatus = SyncBootstrapStatus & {
  guidance?: BootstrapStatusGuidance;
};

const WAIT_FOR_WORKER_MESSAGE =
  'Bootstrap start is complete; an existing worker owns polling; ' +
  'the CLI did not poll inline.';

function formatBootstrapStatus(status: PresentedBootstrapStatus): string {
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
  if (status.triggerId !== undefined) {
    lines.push(`  Trigger ID:       ${status.triggerId}`);
  }
  if (status.actionCount !== undefined) {
    lines.push(`  Action count:     ${status.actionCount}`);
  }
  if (status.actionCounts !== undefined) {
    lines.push(
      '  Actions by status:',
      `    PENDING: ${status.actionCounts.pending}`,
      `    PROCESSING: ${status.actionCounts.processing}`,
      `    SUCCESS: ${status.actionCounts.success}`,
      `    FAILED: ${status.actionCounts.failed}`,
    );
  }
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
  if (status.guidance?.action === 'START') {
    lines.push(
      `  Operator action:  ${status.guidance.command}`,
    );
  } else if (status.guidance?.action === 'WAIT_FOR_WORKER') {
    lines.push(
      `  Operator guidance: ${status.guidance.message}`,
      `  Operator action:  ${status.guidance.command}`,
      `  Next phases:      ${status.guidance.nextPhases.join(', ')}`,
    );
  }
  return lines.join('\n');
}

function presentBootstrapStatus(
  status: SyncBootstrapStatus,
): PresentedBootstrapStatus {
  if (status.phase === 'AWAITING_START') {
    return {
      ...status,
      guidance: {
        action: 'START',
        command: formatBootstrapStartCommand(
          status.processName,
          status.bootstrapRunId,
        ),
      },
    };
  }
  if (status.phase === 'BOOTSTRAPPING') {
    return {
      ...status,
      guidance: {
        action: 'WAIT_FOR_WORKER',
        message: WAIT_FOR_WORKER_MESSAGE,
        transitionComplete: true,
        workerOwnsPolling: true,
        inlinePolling: false,
        command: formatBootstrapStatusCommand(
          status.processName,
          status.bootstrapRunId,
        ),
        nextPhases: [
          'AWAITING_REVIEW',
          'AWAITING_ACTIVATION',
          'FAILED',
        ],
      },
    };
  }
  return status;
}

function formatBootstrapStart(
  result: PresentedBootstrapStatus & { previousPhase: 'AWAITING_START' },
): string {
  const lines = [
    `Started Bootstrap for process ${result.processName}`,
    `  Bootstrap run:    ${result.bootstrapRunId}`,
    `  Previous phase:   ${result.previousPhase}`,
    `  New phase:        ${result.phase}`,
    `  Revision:         ${result.revision}`,
  ];
  if (result.guidance?.action === 'WAIT_FOR_WORKER') {
    lines.push(
      `  Operator guidance: ${result.guidance.message}`,
      `  Operator action:  ${result.guidance.command}`,
      `  Next phases:      ${result.guidance.nextPhases.join(', ')}`,
    );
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
    const proposedOutcomeSuffix =
      reviewCase.state === 'OPEN' &&
      reviewCase.proposalKind === 'CLASSIFY_TARGET' &&
      reviewCase.outcome === 'UNMANAGED'
        ? ' (proposed)'
        : '';
    lines.push(
      `- ${reviewCase.caseId} [${reviewCase.state}] ` +
        `${reviewCase.systemId}/${reviewCase.externalId}`,
      `    Case group:  ${reviewCase.caseGroupId}`,
      `    Reason:      ${reviewCase.reason}`,
      `    Outcome:     ${reviewCase.outcome ?? '(none)'}` +
        proposedOutcomeSuffix,
      `    Candidates:  ${reviewCase.candidateRecordIds.length === 0
        ? '(none)'
        : reviewCase.candidateRecordIds.join(', ')}`,
      `    Pairings:    ${reviewCase.pairings.length === 0
        ? '(none)'
        : reviewCase.pairings
          .map(({ sourceSystemRecordId, targetSystemRecordId }) =>
            `Source System record ID ${sourceSystemRecordId} \u2194 ` +
            `Destination System record ID ${targetSystemRecordId}`
          )
          .join('; ')}`,
      `    Snapshot:    ${reviewCase.snapshotStatus}`,
      `    Proposal:    ${reviewCase.proposalKind}`,
    );
  }
  return lines.join('\n');
}

function formatBootstrapRefresh(result: SyncBootstrapRefresh): string {
  const sourceArrow =
    `${result.before.sourceSnapshotId ?? '(none)'} -> ` +
    `${result.after.status.sourceSnapshotId ?? '(none)'}`;
  const targetArrow =
    `${result.before.targetSnapshotId ?? '(none)'} -> ` +
    `${result.after.status.targetSnapshotId ?? '(none)'}`;
  return [
    `Bootstrap refresh ${result.snapshot} for ${result.bootstrapRunId}`,
    `  Phase:            ${result.before.phase} -> ` +
      result.after.status.phase,
    `  Source snapshot:  ${sourceArrow}`,
    `  Target snapshot:  ${targetArrow}`,
    '  Outcomes:',
    `    Total: ${result.outcomes.total}`,
    `    Auto matches: ${result.outcomes.autoMatches}`,
    `    Planned creates: ${result.outcomes.plannedCreates}`,
    `    Unmanaged: ${result.outcomes.unmanaged}`,
    `    Pending review: ${result.outcomes.pendingManualReview}`,
    formatBootstrapCases(result.after.cases),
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

function formatBootstrapProposalAcceptance(
  result: SyncBootstrapProposalAcceptance,
): string {
  return [
    `Bootstrap run ${result.after.status.bootstrapRunId}`,
    `  Accepted proposal groups: ${result.acceptedProposalGroupCount}`,
    '  Accepted by proposal kind:',
    `    Auto matches: ${result.acceptedCounts.autoMatches}`,
    `    Planned creates: ${result.acceptedCounts.plannedCreates}`,
    `    One-candidate mappings: ` +
      result.acceptedCounts.oneCandidateMappings,
    `    Unmanaged: ${result.acceptedCounts.unmanaged}`,
    '  Skips:',
    `    User-decided skips: ${result.userDecidedSkipCount}`,
    `    Ambiguous skips: ${result.ambiguousSkipCount}`,
    formatBootstrapStatus(result.after.status),
    formatBootstrapCases(result.after.cases),
    'Previously decided and ambiguous proposal groups remain unchanged.',
    'Unresolved cases still require individual review before activation.',
  ].join('\n');
}

function emitSuccess(
  io: SyncCliIo,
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
  io: SyncCliIo,
  json: boolean,
  error: unknown,
  command?: string,
  failure?: SyncBootstrapCommandFailure['kind'],
): void {
  const operatorFailure = error instanceof SyncBootstrapCliCommandError
    ? error.outcome
    : undefined;
  const failureKind = operatorFailure?.kind ?? failure;
  const message = operatorFailure === undefined
    ? command === undefined
      ? errorMessage(error)
      : `${command} failed: ${errorMessage(error)}`
    : `${command ?? 'Bootstrap command'} failed: ${operatorFailure.message}`;
  io.error(json
    ? JSON.stringify({
        ok: false,
        ...(command === undefined ? {} : { command }),
        ...(failureKind === undefined
          ? {}
          : { failure: failureKind }),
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

function createBootstrapOperatorPersistenceGateway(
  environment: Readonly<Record<string, string | undefined>>,
  appDatabaseOptions: ReturnType<typeof resolveAppDatabaseOptions>,
): SyncBootstrapOperatorPersistenceGateway {
  return {
    async open(
      requirement: SyncBootstrapOperatorPersistenceRequirement,
    ) {
      const refreshSnapshot =
        requirement.access === 'write' &&
          requirement.contribution?.kind === 'refresh'
          ? requirement.contribution.snapshot
          : undefined;
      const contributions:
        SyncPersistenceContributionsProvider =
        requirement.access === 'write' &&
            requirement.contribution?.kind === 'activation'
          ? (context) => ({
              bootstrapActivation:
                createEmployeeBootstrapActivationContribution(context),
            })
          : refreshSnapshot !== undefined
            ? (operator) => {
                const connections = validateSystemConfigs(
                  environment,
                  refreshSystemRegistry(refreshSnapshot),
                );
                return {
                  bootstrapRefresh: createSyncBootstrapRefreshProcess(
                    operator,
                    connections,
                    {
                      mockOutbound: environment.MOCK_OUTBOUND === 'true',
                    },
                  ),
                };
              }
            : {};
      const persistence = await openSyncPersistence(
        {
          ...appDatabaseOptions,
          entityPersistence: personEmployeeEntityPersistence,
          ...(requirement.access === 'read' ? { readonly: true } : {}),
        },
        getPersonEmployeeRegistry(),
        contributions,
      );
      return {
        persistence,
        close: () => persistence.close(),
      };
    },
  };
}

export async function runSyncCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: SyncCliIo,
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
  let confirmed: boolean;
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
    confirmed = parsed.values.confirm === true;
    reviewer = parsed.values.reviewer;
    reason = parsed.values.reason;
    classification = parsed.values.classification;
  } catch (error) {
    const attemptedBootstrapCommand =
      argv[0] === 'bootstrap' &&
      typeof argv[1] === 'string'
        ? `bootstrap ${argv[1]}`
        : undefined;
    emitFailure(
      io,
      jsonOutput,
      error,
      attemptedBootstrapCommand,
      attemptedBootstrapCommand === undefined ? undefined : 'INVALID_COMMAND',
    );
    return 1;
  }
  const routeResult = syncCliRouteSchema.safeParse({
    group,
    command,
    process: processName,
  });
  if (!routeResult.success) {
    emitFailure(
      io,
      jsonOutput,
      routeResult.error.issues[0]?.message ?? 'Invalid sync command input',
      group === 'bootstrap' && typeof command === 'string'
        ? `bootstrap ${command}`
        : undefined,
      group === 'bootstrap' ? 'INVALID_COMMAND' : undefined,
    );
    return 1;
  }
  group = routeResult.data.group;
  command = routeResult.data.command;
  const selectedProcess = routeResult.data.process;
  const commandName = `${group} ${command}`;
  if (group === 'bootstrap' && command === 'apply' && !confirmed) {
    emitFailure(io, jsonOutput, 'bootstrap apply requires --confirm');
    return 1;
  }
  if (group === 'bootstrap' && command === 'approve-all' && confirmed) {
    emitFailure(
      io,
      jsonOutput,
      'bootstrap approve-all does not accept --confirm',
      commandName,
      'INVALID_COMMAND',
    );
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
      const output = await executeSyncScheduleCommand({
        command,
        processName: selectedProcess,
        appDatabase: appDatabaseOptions,
        confirmed,
      });
      emitSuccess(
        io,
        jsonOutput,
        commandName,
        selectedProcess,
        output.result,
        output.human,
      );
      return 0;
    }
    await assertSyncProcessRegistered(appDatabaseOptions, selectedProcess);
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
    let reviewPresentation:
      | {
          kind: 'classification';
          input: ReturnType<typeof classificationReviewCliSchema.parse>;
        }
      | {
          kind: 'pairing';
          input: ReturnType<typeof pairingReviewCliSchema.parse>;
        }
      | undefined;
    const operatorCommand: SyncBootstrapOperatorCommand =
      command === 'status'
        ? {
            kind: 'STATUS',
            processName: selectedProcess,
            ...selectedRunOptions,
          }
        : command === 'cases'
          ? {
              kind: 'CASES',
              processName: selectedProcess,
              ...selectedRunOptions,
            }
          : command === 'start'
            ? {
                kind: 'START',
                processName: selectedProcess,
                ...selectedCommandOptions,
              }
            : command === 'refresh'
              ? {
                  kind: 'REFRESH',
                  processName: selectedProcess,
                  snapshot: refreshSource ? 'source' : 'target',
                  ...selectedCommandOptions,
                }
              : command === 'apply'
                ? {
                    kind: 'ACTIVATE',
                    processName: selectedProcess,
                    input: activationCliSchema.parse({
                      expectedSourcePollingRunId: sourceSnapshotId,
                      expectedTargetPollingRunId: targetSnapshotId,
                      maximumSnapshotAgeMs,
                      reviewer,
                      reason,
                    }),
                    ...selectedCommandOptions,
                  }
                : command === 'approve-all'
                  ? {
                      kind: 'APPROVE_ALL',
                      processName: selectedProcess,
                      input: proposalAcceptanceCliSchema.parse({
                        expectedSourcePollingRunId: sourceSnapshotId,
                        expectedTargetPollingRunId: targetSnapshotId,
                        reviewer,
                        reason,
                      }),
                      ...selectedCommandOptions,
                    }
                  : command === 'classify'
                    ? (() => {
                        const input = classificationReviewCliSchema.parse({
                          expectedSourcePollingRunId: sourceSnapshotId,
                          expectedTargetPollingRunId: targetSnapshotId,
                          targetSystemRecordId,
                          classification,
                          reviewer,
                          reason,
                        });
                        reviewPresentation = { kind: 'classification', input };
                        return {
                          kind: 'REVIEW' as const,
                          processName: selectedProcess,
                          input: {
                            ...input,
                            decision: 'CLASSIFY' as const,
                          },
                          ...selectedCommandOptions,
                        };
                      })()
                    : (() => {
                        const input = pairingReviewCliSchema.parse({
                          expectedSourcePollingRunId: sourceSnapshotId,
                          expectedTargetPollingRunId: targetSnapshotId,
                          sourceSystemRecordId,
                          targetSystemRecordId,
                          reviewer,
                          reason,
                        });
                        reviewPresentation = { kind: 'pairing', input };
                        return {
                          kind: 'REVIEW' as const,
                          processName: selectedProcess,
                          input: {
                            ...input,
                            decision: command === 'approve'
                              ? 'APPROVE' as const
                              : 'REJECT' as const,
                          },
                          ...selectedCommandOptions,
                        };
                      })();
    const service = new SyncBootstrapOperatorService(
      createBootstrapOperatorPersistenceGateway(
        environment,
        appDatabaseOptions,
      ),
    );
    const outcome = await service.execute(operatorCommand);
    if (!outcome.ok) throw new SyncBootstrapCliCommandError(outcome);

    switch (outcome.kind) {
      case 'START': {
        const result = {
          previousPhase: 'AWAITING_START' as const,
          ...presentBootstrapStatus(outcome.result.after.status),
        };
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          result,
          formatBootstrapStart(result),
        );
        break;
      }
      case 'ACTIVATE':
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          outcome.result,
          formatBootstrapActivation(outcome.result),
        );
        break;
      case 'APPROVE_ALL':
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          outcome.result,
          formatBootstrapProposalAcceptance(outcome.result),
        );
        break;
      case 'REVIEW': {
        if (reviewPresentation === undefined) {
          throw new Error('Bootstrap review presentation is missing');
        }
        const status = outcome.result.after.status;
        const cases = outcome.result.after.cases;
        const reviewResult: BootstrapMappingDecisionResult | undefined =
          outcome.result.review;
        const humanLines = reviewPresentation.kind === 'classification'
          ? [
              `Classified target-only record ` +
                `${reviewPresentation.input.targetSystemRecordId} as UNMANAGED`,
              formatBootstrapStatus(status),
              formatBootstrapCases(cases),
            ]
          : [
              `${command === 'approve' ? 'Approved' : 'Rejected'} pairing ` +
                `${reviewPresentation.input.sourceSystemRecordId} -> ` +
                reviewPresentation.input.targetSystemRecordId,
              ...(reviewResult === undefined
                ? []
                : [
                    `Resolved linked cases: ` +
                      reviewResult.resolvedCaseCount,
                  ]),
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
            review: reviewPresentation.input,
            ...(reviewResult === undefined ? {} : { reviewResult }),
            status,
            cases,
          },
          humanLines.join('\n'),
        );
        break;
      }
      case 'REFRESH':
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          outcome.result,
          formatBootstrapRefresh(outcome.result),
        );
        break;
      case 'STATUS': {
        const presented = presentBootstrapStatus(outcome.result);
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          presented,
          formatBootstrapStatus(presented),
        );
        break;
      }
      case 'CASES':
        emitSuccess(
          io,
          jsonOutput,
          commandName,
          selectedProcess,
          outcome.result,
          formatBootstrapCases(outcome.result),
        );
        break;
    }
    return 0;
  } catch (error) {
    emitFailure(
      io,
      jsonOutput,
      error,
      commandName,
      group === 'bootstrap' && error instanceof z.ZodError
        ? 'INVALID_COMMAND'
        : undefined,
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
