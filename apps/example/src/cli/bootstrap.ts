// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  openSyncBootstrapOperatorPersistence,
  SyncBootstrapOperatorService,
  type SyncBootstrapCases,
  type SyncBootstrapOperatorActivation,
  type SyncBootstrapRefresh,
  type SyncBootstrapStatus,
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

const PROCESS_NAME = 'hr-employees-learning';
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
  'Usage: bootstrap <command> [--bootstrap-run-id <id>]',
  '       bootstrap refresh (--source | --target) ' +
    '[--bootstrap-run-id <id>]',
  '       bootstrap apply --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --maximum-snapshot-age-ms <ms> ' +
    '--reviewer <identity> --reason <text> --confirm ' +
    '[--revision <revision>] ' +
    '[--bootstrap-run-id <id>]',
  '       bootstrap approve --source-system-record-id <id> ' +
    '--target-system-record-id <id> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--revision <revision>]',
  '       bootstrap reject --source-system-record-id <id> ' +
    '--target-system-record-id <id> --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--revision <revision>]',
  '       bootstrap classify --target-system-record-id <id> ' +
    '--classification UNMANAGED --source-snapshot-id <id> ' +
    '--target-snapshot-id <id> --reviewer <identity> --reason <text> ' +
    '[--revision <revision>]',
  '',
  'Commands:',
  '  status  Show the selected Sync Bootstrap run',
  '  cases   List the selected run\'s current review cases',
  '  refresh Repoll one snapshot and recalculate the selected run',
  '  apply   Activate the selected run after explicit confirmation',
  '  approve Approve an exact source-to-target pairing',
  '  reject  Reject an exact source-to-target pairing',
  '  classify Mark a target-only record as UNMANAGED',
  '',
  'Without --bootstrap-run-id the latest hr-employees-learning run',
  '(by started_at, then row order) is selected.',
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

export async function runBootstrapCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: BootstrapCliIo,
): Promise<number> {
  let command: string | undefined;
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
      },
      allowPositionals: true,
    });
    command = parsed.positionals[0];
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
    io.error(errorMessage(error));
    io.error(USAGE);
    return 1;
  }
  if (command !== 'status' &&
      command !== 'cases' &&
      command !== 'refresh' &&
      command !== 'apply' &&
      command !== 'approve' &&
      command !== 'reject' &&
      command !== 'classify') {
    io.error(command === undefined
      ? 'A command is required'
      : `Unknown command: ${command}`);
    io.error(USAGE);
    return 1;
  }
  if (command === 'apply' && !confirmApply) {
    io.error('bootstrap apply requires --confirm');
    io.error(USAGE);
    return 1;
  }
  if (command === 'refresh' && refreshSource === refreshTarget) {
    io.error('bootstrap refresh requires exactly one of --source or --target');
    io.error(USAGE);
    return 1;
  }

  try {
    const appDatabaseOptions = resolveAppDatabaseOptions(environment);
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
      const persistence = openSyncBootstrapOperatorPersistence(
        appDatabaseOptions,
        getPersonEmployeeRegistry(),
        personEmployeeEntityPersistence,
        (operator) => ({
          bootstrapActivation:
            createEmployeeBootstrapActivationContribution(operator),
        }),
      );
      try {
        const service = new SyncBootstrapOperatorService(
          persistence.operator.sync,
        );
        io.out(formatBootstrapActivation(
          service.activate(PROCESS_NAME, input, selectedCommandOptions),
        ));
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
      const persistence = openSyncBootstrapOperatorPersistence(
        appDatabaseOptions,
        getPersonEmployeeRegistry(),
        personEmployeeEntityPersistence,
      );
      try {
        const service = new SyncBootstrapOperatorService(
          persistence.operator.sync,
        );
        let bootstrapRunIdAfterReview: string;
        if (parsedReview.kind === 'classification') {
          const input = parsedReview.input;
          service.classifyTargetOnly(
            PROCESS_NAME,
            input,
            selectedCommandOptions,
          );
          const status = service.getStatus(PROCESS_NAME, selectedRunOptions);
          bootstrapRunIdAfterReview = status.bootstrapRunId;
          io.out(
            `Classified target-only record ${input.targetSystemRecordId} ` +
              'as UNMANAGED',
          );
        } else {
          const input = parsedReview.input;
          const result = command === 'approve'
            ? service.approvePairing(
                PROCESS_NAME,
                input,
                selectedCommandOptions,
              )
            : service.rejectPairing(
                PROCESS_NAME,
                input,
                selectedCommandOptions,
              );
          bootstrapRunIdAfterReview = service.getStatus(
            PROCESS_NAME,
            selectedRunOptions,
          ).bootstrapRunId;
          io.out(
            `${command === 'approve' ? 'Approved' : 'Rejected'} pairing ` +
              `${result.sourceSystemRecordId} -> ` +
              result.targetSystemRecordId,
          );
          for (const pairing of result.remainingPairings) {
            io.out(
              `Pairing decision required: ` +
                `${pairing.sourceSystemRecordId} -> ` +
                pairing.targetSystemRecordId,
            );
          }
        }
        io.out(formatBootstrapStatus(
          service.getStatus(PROCESS_NAME, {
            bootstrapRunId: bootstrapRunIdAfterReview,
          }),
        ));
        io.out(formatBootstrapCases(
          service.listCases(PROCESS_NAME, {
            bootstrapRunId: bootstrapRunIdAfterReview,
          }),
        ));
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
      const persistence = openSyncBootstrapOperatorPersistence(
        appDatabaseOptions,
        getPersonEmployeeRegistry(),
        personEmployeeEntityPersistence,
        (operator) => ({
          bootstrapRefresh: createSyncBootstrapRefreshProcess(
            operator,
            connections,
          ),
        }),
      );
      try {
        const service = new SyncBootstrapOperatorService(
          persistence.operator.sync,
        );
        io.out(formatBootstrapRefresh(await service.refresh(
          PROCESS_NAME,
          snapshot,
          selectedRunOptions,
        )));
        return 0;
      } finally {
        persistence.close();
      }
    }
    const persistence = openSyncBootstrapOperatorPersistence(
      appDatabaseOptions,
      getPersonEmployeeRegistry(),
      personEmployeeEntityPersistence,
    );
    try {
      const service = new SyncBootstrapOperatorService(
        persistence.operator.sync,
      );
      if (command === 'status') {
        io.out(formatBootstrapStatus(
          service.getStatus(PROCESS_NAME, selectedRunOptions),
        ));
      } else {
        io.out(formatBootstrapCases(
          service.listCases(PROCESS_NAME, selectedRunOptions),
        ));
      }
      return 0;
    } finally {
      persistence.close();
    }
  } catch (error) {
    io.error(`bootstrap ${command} failed: ${errorMessage(error)}`);
    return 1;
  }
}

const executedScript = process.argv[1];
if (executedScript !== undefined &&
    import.meta.url === pathToFileURL(realpathSync(executedScript)).href) {
  void runBootstrapCli(process.argv.slice(2), process.env, {
    out: (text) => process.stdout.write(`${text}\n`),
    error: (text) => process.stderr.write(`${text}\n`),
  }).then((exitCode) => {
    process.exitCode = exitCode;
  });
}
