// SPDX-License-Identifier: Apache-2.0
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { z } from 'zod';

const PROCESS_NAME = 'hr-employees-learning';

/**
 * Minimal read surface shared by the engine `DatabaseConnection` and a raw
 * `better-sqlite3` handle. The inspection services below form the service
 * boundary a future frontend can reuse.
 */
export interface BootstrapInspectionStatement {
  get(...parameters: unknown[]): unknown;
  all(...parameters: unknown[]): unknown[];
}

export interface BootstrapInspectionDatabase {
  prepare(sql: string): BootstrapInspectionStatement;
}

/** Operator-facing failure with an actionable message. */
export class BootstrapInspectionError extends Error {}

export interface BootstrapInspectionOptions {
  bootstrapRunId?: string;
}

export interface BootstrapStatus {
  bootstrapRunId: string;
  processName: string;
  phase:
    | 'BOOTSTRAPPING'
    | 'AWAITING_REVIEW'
    | 'AWAITING_ACTIVATION'
    | 'SUCCESS'
    | 'FAILED';
  syncRunId: string;
  startedAt: string;
  completedAt: string | undefined;
  errorMessage: string | undefined;
  sourceSystemId: string;
  targetSystemId: string;
  sourceSnapshotId: string | undefined;
  targetSnapshotId: string | undefined;
  reviewCounts: {
    current: number;
    open: number;
    resolved: number;
  };
  schedule: {
    registered: boolean;
    enabled: boolean | undefined;
    nextDueAt: string | undefined;
    wasEnabledBeforeBootstrap: boolean | undefined;
  };
}

export interface BootstrapReviewCaseView {
  caseId: string;
  bootstrapRunId: string;
  systemId: string;
  externalId: string;
  reason: string;
  outcome: string | undefined;
  state: 'OPEN' | 'RESOLVED';
  candidateRecordIds: string[];
  snapshotStatus: string;
  proposalKind: string;
}

const optionalText = z.string().nullish()
  .transform((value) => value ?? undefined);
const optionalFlag = z.union([z.literal(0), z.literal(1)]).nullish()
  .transform((value) => value === null || value === undefined
    ? undefined
    : value === 1);

const bootstrapRunRowSchema = z.object({
  id: z.string().min(1),
  process_name: z.string().min(1),
  status: z.enum([
    'BOOTSTRAPPING',
    'AWAITING_REVIEW',
    'AWAITING_ACTIVATION',
    'SUCCESS',
    'FAILED',
  ]),
  sync_run_id: z.string().min(1),
  started_at: z.string().min(1),
  completed_at: optionalText,
  error_message: optionalText,
  source_system_id: z.string().min(1),
  target_system_id: z.string().min(1),
  source_polling_run_id: optionalText,
  target_polling_run_id: optionalText,
  schedule_was_enabled: optionalFlag,
});

type BootstrapRunRow = z.infer<typeof bootstrapRunRowSchema>;

const reviewCountsRowSchema = z.object({
  current: z.number().int().min(0),
  open: z.number().int().min(0),
  resolved: z.number().int().min(0),
});

const scheduleRowSchema = z.object({
  enabled: z.union([z.literal(0), z.literal(1)]),
  next_due_at: z.string().min(1),
});

const jsonText = (description: string) => z.string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: `${description} is not valid JSON` });
      return z.NEVER;
    }
  });

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    .join('; ');
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseMalformable<Schema extends z.ZodType>(
  schema: Schema,
  row: unknown,
  description: string,
): z.output<Schema> {
  const parsed = schema.safeParse(row);
  if (!parsed.success) {
    throw new BootstrapInspectionError(
      `${description} in the APP Database is malformed: ` +
        formatZodIssues(parsed.error),
    );
  }
  return parsed.data;
}

const reviewCaseRowSchema = z.object({
  id: z.string().min(1),
  bootstrap_run_id: z.string().min(1),
  system_id: z.string().min(1),
  external_id: z.string().min(1),
  reason: z.string().min(1),
  outcome: optionalText,
  state: z.enum(['OPEN', 'RESOLVED']),
  candidate_ids: jsonText('candidate_ids')
    .pipe(z.array(z.string())),
  snapshot_status: z.enum(['CURRENT', 'STALE']),
  proposal: jsonText('proposal')
    .pipe(z.object({ kind: z.string().min(1) }).loose()),
});

const RUN_COLUMNS = `
  id, process_name, status, sync_run_id, started_at, completed_at,
  error_message, source_system_id, target_system_id,
  source_polling_run_id, target_polling_run_id, schedule_was_enabled
`;

function parseBootstrapRunRow(row: unknown): BootstrapRunRow {
  return parseMalformable(bootstrapRunRowSchema, row, 'Bootstrap run data');
}

function selectBootstrapRun(
  database: BootstrapInspectionDatabase,
  bootstrapRunId: string | undefined,
): BootstrapRunRow {
  if (bootstrapRunId !== undefined) {
    const row = database.prepare(`
      SELECT ${RUN_COLUMNS}
      FROM sync_bootstrap_runs
      WHERE id = ?
    `).get(bootstrapRunId);
    if (row === undefined) {
      throw new BootstrapInspectionError(
        `Bootstrap run ${bootstrapRunId} was not found; ` +
          'run "bootstrap status" without --bootstrap-run-id to inspect ' +
          'the latest run',
      );
    }
    return parseBootstrapRunRow(row);
  }

  const row = database.prepare(`
    SELECT ${RUN_COLUMNS}
    FROM sync_bootstrap_runs
    WHERE process_name = ?
    ORDER BY started_at DESC, rowid DESC
    LIMIT 1
  `).get(PROCESS_NAME);
  if (row === undefined) {
    throw new BootstrapInspectionError(
      `No ${PROCESS_NAME} Bootstrap run exists yet; ` +
        'start the engine so the Sync Bootstrap can record one',
    );
  }
  return parseBootstrapRunRow(row);
}

/**
 * Resolves the Bootstrap run the inspection commands operate on: the
 * explicit run when provided, otherwise the latest hr-employees-learning
 * run by started_at, then row order.
 */
export function resolveBootstrapRunId(
  database: BootstrapInspectionDatabase,
  options: BootstrapInspectionOptions = {},
): string {
  return selectBootstrapRun(database, options.bootstrapRunId).id;
}

export function getBootstrapStatus(
  database: BootstrapInspectionDatabase,
  options: BootstrapInspectionOptions = {},
): BootstrapStatus {
  const run = selectBootstrapRun(database, options.bootstrapRunId);

  const countsRow = database.prepare(`
    SELECT
      COUNT(*) AS current,
      COALESCE(SUM(CASE WHEN state = 'OPEN' THEN 1 ELSE 0 END), 0) AS open,
      COALESCE(SUM(CASE WHEN state = 'RESOLVED' THEN 1 ELSE 0 END), 0)
        AS resolved
    FROM sync_bootstrap_review_cases
    WHERE bootstrap_run_id = ?
      AND required_for_activation = 1
      AND snapshot_status = 'CURRENT'
  `).get(run.id);
  const counts = parseMalformable(
    reviewCountsRowSchema,
    countsRow,
    'Review case count data',
  );

  const scheduleRow = database.prepare(`
    SELECT enabled, next_due_at
    FROM sync_schedules
    WHERE process_name = ?
  `).get(run.process_name);
  const schedule = scheduleRow === undefined
    ? undefined
    : parseMalformable(
        scheduleRowSchema,
        scheduleRow,
        `Schedule data for process ${run.process_name}`,
      );

  return {
    bootstrapRunId: run.id,
    processName: run.process_name,
    phase: run.status,
    syncRunId: run.sync_run_id,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    errorMessage: run.error_message,
    sourceSystemId: run.source_system_id,
    targetSystemId: run.target_system_id,
    sourceSnapshotId: run.source_polling_run_id,
    targetSnapshotId: run.target_polling_run_id,
    reviewCounts: {
      current: counts.current,
      open: counts.open,
      resolved: counts.resolved,
    },
    schedule: {
      registered: schedule !== undefined,
      enabled: schedule === undefined ? undefined : schedule.enabled === 1,
      nextDueAt: schedule?.next_due_at,
      wasEnabledBeforeBootstrap: run.schedule_was_enabled,
    },
  };
}

export function listBootstrapReviewCases(
  database: BootstrapInspectionDatabase,
  options: BootstrapInspectionOptions = {},
): BootstrapReviewCaseView[] {
  const run = selectBootstrapRun(database, options.bootstrapRunId);

  const rows = database.prepare(`
    SELECT id, bootstrap_run_id, system_id, external_id, reason,
           outcome, state, candidate_ids, snapshot_status, proposal
    FROM sync_bootstrap_review_cases
    WHERE bootstrap_run_id = ?
      AND required_for_activation = 1
      AND snapshot_status = 'CURRENT'
    ORDER BY created_at ASC, rowid ASC
  `).all(run.id);

  return rows.map((row) => {
    const caseId = typeof row === 'object' && row !== null && 'id' in row
      ? String((row as { id: unknown }).id)
      : '(unknown)';
    const parsed = reviewCaseRowSchema.safeParse(row);
    if (!parsed.success) {
      throw new BootstrapInspectionError(
        `Review case ${caseId} in the APP Database is malformed: ` +
          formatZodIssues(parsed.error),
      );
    }
    return {
      caseId: parsed.data.id,
      bootstrapRunId: parsed.data.bootstrap_run_id,
      systemId: parsed.data.system_id,
      externalId: parsed.data.external_id,
      reason: parsed.data.reason,
      outcome: parsed.data.outcome,
      state: parsed.data.state,
      candidateRecordIds: parsed.data.candidate_ids,
      snapshotStatus: parsed.data.snapshot_status,
      proposalKind: parsed.data.proposal.kind,
    };
  });
}

export interface BootstrapCliIo {
  out(text: string): void;
  error(text: string): void;
}

const USAGE = [
  'Usage: bootstrap <command> [--bootstrap-run-id <id>]',
  '',
  'Commands:',
  '  status  Show the selected Sync Bootstrap run',
  '  cases   List the selected run\'s current review cases',
  '',
  'Without --bootstrap-run-id the latest hr-employees-learning run',
  '(by started_at, then row order) is selected.',
].join('\n');

function resolveAppDatabasePath(
  environment: Readonly<Record<string, string | undefined>>,
): string {
  const connectionType = environment.APP_CONNECTION_TYPE;
  if (connectionType === undefined || connectionType.trim() === '') {
    throw new BootstrapInspectionError('APP_CONNECTION_TYPE is required');
  }
  if (connectionType !== 'sqlite') {
    throw new BootstrapInspectionError(
      'APP_CONNECTION_TYPE must be sqlite; ' +
        'APP api connections are not supported',
    );
  }
  for (const variable of ['APP_API_URL', 'APP_API_TOKEN'] as const) {
    const value = environment[variable];
    if (value !== undefined && value.trim() !== '') {
      throw new BootstrapInspectionError(
        `${variable} must be empty for the sqlite APP connection; ` +
          'remove it to disambiguate the connection',
      );
    }
  }
  const connectionString = environment.APP_CONNECTION_STRING;
  if (connectionString === undefined || connectionString.trim() === '') {
    throw new BootstrapInspectionError(
      'APP_CONNECTION_STRING is required for the sqlite APP connection',
    );
  }
  if (connectionString.trim() === ':memory:') {
    throw new BootstrapInspectionError(
      'APP_CONNECTION_STRING points at an in-memory database, which ' +
        'cannot be inspected; use the SQLite file the engine writes to',
    );
  }
  return path.resolve(process.cwd(), connectionString.trim());
}

function openInspectionDatabase(databasePath: string): Database.Database {
  // Deliberate, surfaced deviation from ADR-0002's AppPersistence boundary:
  // this temporary operator CLI opens the APP Database file directly in
  // read-only mode because the engine exposes no read-only inspection
  // boundary. Remove once a frontend consumes the services above through
  // an engine-provided boundary.
  try {
    return new Database(databasePath, {
      readonly: true,
      fileMustExist: true,
    });
  } catch (error) {
    throw new BootstrapInspectionError(
      `Unable to open the APP Database at ${databasePath}: ` +
        errorMessage(error),
    );
  }
}

function formatBootstrapStatus(status: BootstrapStatus): string {
  const lines = [
    `Bootstrap run ${status.bootstrapRunId}`,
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

function formatBootstrapCases(
  bootstrapRunId: string,
  cases: readonly BootstrapReviewCaseView[],
): string {
  if (cases.length === 0) {
    return `No current review cases for Bootstrap run ${bootstrapRunId}`;
  }
  const lines = [
    `Review cases for Bootstrap run ${bootstrapRunId} ` +
      `(${cases.length} current)`,
  ];
  for (const reviewCase of cases) {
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

export function runBootstrapCli(
  argv: readonly string[],
  environment: Readonly<Record<string, string | undefined>>,
  io: BootstrapCliIo,
): number {
  let command: string | undefined;
  let bootstrapRunId: string | undefined;
  try {
    const parsed = parseArgs({
      args: [...argv],
      options: {
        'bootstrap-run-id': { type: 'string' },
      },
      allowPositionals: true,
    });
    command = parsed.positionals[0];
    bootstrapRunId = parsed.values['bootstrap-run-id'];
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    io.error(USAGE);
    return 1;
  }
  if (command !== 'status' && command !== 'cases') {
    io.error(command === undefined
      ? 'A command is required'
      : `Unknown command: ${command}`);
    io.error(USAGE);
    return 1;
  }

  let database: Database.Database | undefined;
  try {
    database = openInspectionDatabase(resolveAppDatabasePath(environment));
    const options: BootstrapInspectionOptions =
      bootstrapRunId === undefined ? {} : { bootstrapRunId };
    if (command === 'status') {
      io.out(formatBootstrapStatus(getBootstrapStatus(database, options)));
    } else {
      const runId = resolveBootstrapRunId(database, options);
      const cases = listBootstrapReviewCases(database, {
        bootstrapRunId: runId,
      });
      io.out(formatBootstrapCases(runId, cases));
    }
    return 0;
  } catch (error) {
    io.error(`bootstrap ${command} failed: ${errorMessage(error)}`);
    return 1;
  } finally {
    database?.close();
  }
}

const executedScript = process.argv[1];
if (executedScript !== undefined &&
    import.meta.url === pathToFileURL(realpathSync(executedScript)).href) {
  process.exitCode = runBootstrapCli(process.argv.slice(2), process.env, {
    out: (text) => process.stdout.write(`${text}\n`),
    error: (text) => process.stderr.write(`${text}\n`),
  });
}
