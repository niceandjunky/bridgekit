// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';
import {
  allAppDatabaseCases,
  openTestAppPersistence,
} from '../support/live-app-database.js';

describe('Sync Bootstrap proposal acceptance persistence', () => {
  it.each(allAppDatabaseCases())(
    'accepts every definite untouched proposal group in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-accept-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_REVIEW'
          )
        `, [
          bootstrapRunId,
          processName,
          `sync-accept-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'auto-source', 'AUTO_MATCH', 'EXACT_MATCH',
             '["auto-target"]', '{}',
             '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"auto-source","targetSystemRecordId":"auto-target"}'),
            (?, 'fulfillment', 'auto-target', 'AUTO_MATCH', 'EXACT_MATCH',
             '["auto-source"]', '{}',
             '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"auto-source","targetSystemRecordId":"auto-target"}'),
            (?, 'orders', 'create-source', 'PLANNED_CREATE', 'NO_MATCH',
             '[]', '{}',
             '{"kind":"CREATE","sourceSystemRecordId":"create-source"}'),
            (?, 'fulfillment', 'unmanaged-target', 'UNMANAGED', 'TARGET_ONLY',
             '[]', '{}',
             '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED","systemRecordId":"unmanaged-target"}'),
            (?, 'orders', 'mapped-source', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["mapped-target"]', '{}',
             '{"kind":"REVIEW_MAPPING","sourceSystemRecordId":"mapped-source","targetSystemRecordId":"mapped-target","candidateSystemRecordIds":["mapped-target"]}'),
            (?, 'fulfillment', 'mapped-target', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["mapped-source"]', '{}',
             '{"kind":"REVIEW_MAPPING","sourceSystemRecordId":"mapped-source","targetSystemRecordId":"mapped-target","candidateSystemRecordIds":["mapped-source"]}'),
            (?, 'orders', 'ambiguous-source', 'PENDING_MANUAL_REVIEW',
             'AMBIGUOUS', '["ambiguous-target-1","ambiguous-target-2"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-target-1","ambiguous-target-2"]}'),
            (?, 'fulfillment', 'ambiguous-target-1', 'PENDING_MANUAL_REVIEW',
             'AMBIGUOUS', '["ambiguous-source"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-source"]}'),
            (?, 'fulfillment', 'ambiguous-target-2', 'PENDING_MANUAL_REVIEW',
             'AMBIGUOUS', '["ambiguous-source"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-source"]}')
        `, Array.from({ length: 9 }, () => bootstrapRunId));
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome,
            required_for_activation, snapshot_status
          ) VALUES
            (?, ?, 'orders', 'mapped-source', 'PARTIAL_MATCH',
             '["mapped-target"]', '{}',
             '{"kind":"REVIEW_MAPPING","sourceSystemRecordId":"mapped-source","targetSystemRecordId":"mapped-target","candidateSystemRecordIds":["mapped-target"]}',
             'PENDING_MANUAL_REVIEW', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'mapped-target', 'PARTIAL_MATCH',
             '["mapped-source"]', '{}',
             '{"kind":"REVIEW_MAPPING","sourceSystemRecordId":"mapped-source","targetSystemRecordId":"mapped-target","candidateSystemRecordIds":["mapped-source"]}',
             'PENDING_MANUAL_REVIEW', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'unmanaged-target', 'TARGET_ONLY',
             '[]', '{}',
             '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED","systemRecordId":"unmanaged-target"}',
             'UNMANAGED', 1, 'CURRENT'),
            (?, ?, 'orders', 'ambiguous-source', 'AMBIGUOUS',
             '["ambiguous-target-1","ambiguous-target-2"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-target-1","ambiguous-target-2"]}',
             'PENDING_MANUAL_REVIEW', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'ambiguous-target-1', 'AMBIGUOUS',
             '["ambiguous-source"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-source"]}',
             'PENDING_MANUAL_REVIEW', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'ambiguous-target-2', 'AMBIGUOUS',
             '["ambiguous-source"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["ambiguous-source"]}',
             'PENDING_MANUAL_REVIEW', 1, 'CURRENT')
        `, [
          `case-mapped-source-${suffix}`, bootstrapRunId,
          `case-mapped-target-${suffix}`, bootstrapRunId,
          `case-unmanaged-${suffix}`, bootstrapRunId,
          `case-ambiguous-source-${suffix}`, bootstrapRunId,
          `case-ambiguous-target-1-${suffix}`, bootstrapRunId,
          `case-ambiguous-target-2-${suffix}`, bootstrapRunId,
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        const acceptance = await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'operator@example.test',
          reason: 'accept definite proposal baseline',
          now: new Date('2026-12-10T22:30:00.000Z'),
        });
        const result = acceptance.inspection;

        expect(result).toMatchObject({
          bootstrapRunId,
          processName,
          phase: 'AWAITING_REVIEW',
          reviewer: 'operator@example.test',
          reason: 'accept definite proposal baseline',
          acceptedAt: '2026-12-10T22:30:00.000Z',
          acceptedProposalGroupCount: 4,
          acceptedCounts: {
            autoMatches: 1,
            plannedCreates: 1,
            oneCandidateMappings: 1,
            unmanaged: 1,
          },
          userDecidedSkipCount: 0,
          ambiguousSkipCount: 1,
        });
        expect(result.cases).toEqual(expect.arrayContaining([
          expect.objectContaining({
            externalId: 'auto-source',
            proposalKind: 'APPROVE_MAPPING',
            state: 'RESOLVED',
          }),
          expect.objectContaining({
            externalId: 'auto-target',
            proposalKind: 'APPROVE_MAPPING',
            state: 'RESOLVED',
          }),
          expect.objectContaining({
            externalId: 'create-source',
            proposalKind: 'CREATE',
            state: 'RESOLVED',
          }),
          expect.objectContaining({
            externalId: 'mapped-source',
            proposalKind: 'REVIEW_MAPPING',
            state: 'RESOLVED',
          }),
          expect.objectContaining({
            externalId: 'mapped-target',
            proposalKind: 'REVIEW_MAPPING',
            state: 'RESOLVED',
          }),
          expect.objectContaining({
            externalId: 'unmanaged-target',
            proposalKind: 'CLASSIFY_TARGET',
            state: 'RESOLVED',
          }),
        ]));
        expect(result.cases.filter(({ state }) => state === 'OPEN'))
          .toHaveLength(3);
        await expect(persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'other-operator@example.test',
          reason: 'stale repeat',
        })).rejects.toMatchObject({
          code: 'STALE_REVISION',
        });
        const repeatedTransaction =
          await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: result.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'other-operator@example.test',
          reason: 'repeat accepted proposals',
          now: new Date('2026-12-10T22:31:00.000Z'),
        });
        const repeated = repeatedTransaction.inspection;
        expect(repeated).toMatchObject({
          acceptedAt: '2026-12-10T22:31:00.000Z',
          acceptedProposalGroupCount: 0,
          acceptedCounts: {
            autoMatches: 0,
            plannedCreates: 0,
            oneCandidateMappings: 0,
            unmanaged: 0,
          },
          userDecidedSkipCount: 4,
          ambiguousSkipCount: 1,
        });
        const persistedDecisions = await persistence.execute<{
          reviewer: string;
          proposal: string | Record<string, unknown>;
        }>(`
          SELECT reviewer, proposal
          FROM sync_bootstrap_review_cases
          WHERE bootstrap_run_id = ?
            AND state = 'RESOLVED'
        `, [bootstrapRunId]);
        expect(persistedDecisions.rows).toHaveLength(6);
        for (const persisted of persistedDecisions.rows) {
          const proposal = typeof persisted.proposal === 'string'
            ? JSON.parse(persisted.proposal) as Record<string, unknown>
            : persisted.proposal;
          expect(persisted.reviewer).toBe('operator@example.test');
          expect(proposal.reviewedAt).toBe('2026-12-10T22:30:00.000Z');
        }
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'skips a linked group after either opposite case was user-decided in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-decided-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-decided-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'source-1', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["target-1"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-1"]}'),
            (?, 'fulfillment', 'target-1', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["source-1"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-1"]}')
        `, [bootstrapRunId, bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status, decision,
            decision_reason, reviewer, decided_at,
            approved_source_polling_run_id,
            approved_target_polling_run_id, approval_valid
          ) VALUES
            (?, ?, 'orders', 'source-1', 'PARTIAL_MATCH',
             '["target-1"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-1"],"pairingDecisions":[{"sourceSystemRecordId":"source-1","targetSystemRecordId":"target-1","decision":"APPROVE_MAPPING","sourcePollingRunId":"poll-source","targetPollingRunId":"poll-target"}]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT',
             'APPROVE_MAPPING', 'verified', 'first-operator', CURRENT_TIMESTAMP,
             'poll-source', 'poll-target', 0),
            (?, ?, 'fulfillment', 'target-1', 'PARTIAL_MATCH',
             '["source-1"]', '{}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-1"]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT',
             NULL, NULL, NULL, NULL, NULL, NULL, 0)
        `, [
          `case-source-${suffix}`, bootstrapRunId,
          `case-target-${suffix}`, bootstrapRunId,
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        const acceptance =
          await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'bulk-operator@example.test',
          reason: 'accept untouched proposals',
        });
        const result = acceptance.inspection;

        expect(result).toMatchObject({
          acceptedProposalGroupCount: 0,
          userDecidedSkipCount: 1,
          ambiguousSkipCount: 0,
        });
        expect(result.cases.map(({ state }) => state)).toEqual([
          'OPEN',
          'OPEN',
        ]);
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rolls back an earlier mutation when a later linked effect fails in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-rollback-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_ACTIVATION'
          )
        `, [bootstrapRunId, processName, `sync-rollback-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'a-source', 'AUTO_MATCH', 'EXACT_MATCH',
             '["z-target"]', '{}',
             '{"kind":"APPROVE_MAPPING","targetSystemRecordId":"z-target"}'),
            (?, 'fulfillment', 'z-target', 'AUTO_MATCH', 'EXACT_MATCH',
             '["a-source"]', '{}',
             '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"a-source"}')
        `, [bootstrapRunId, bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, snapshot_status
          ) VALUES (
            ?, ?, 'fulfillment', 'z-target', 'EXACT_MATCH',
            '["a-source"]', '{}',
            '{"kind":"APPROVE_MAPPING","sourceSystemRecordId":"a-source"}',
            'AUTO_MATCH', 'STALE'
          )
        `, [`case-stale-${suffix}`, bootstrapRunId]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        await expect(persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'operator@example.test',
          reason: 'accept definite proposals',
        })).rejects.toThrow();

        const after = await persistence.sync.inspectBootstrap({
          processName,
        });
        expect(after.phase).toBe('AWAITING_ACTIVATION');
        expect(after.cases).toEqual([]);
        expect(after.revision).toBe(before.revision);
        const currentCases = await persistence.execute<{ count: number }>(`
          SELECT COUNT(*) AS count
          FROM sync_bootstrap_review_cases
          WHERE bootstrap_run_id = ? AND snapshot_status = 'CURRENT'
        `, [bootstrapRunId]);
        expect(Number(currentCases.rows[0]?.count)).toBe(0);
        const sourceOutcome = await persistence.execute<{
          proposal: string | Record<string, unknown>;
        }>(`
          SELECT proposal
          FROM sync_bootstrap_outcomes
          WHERE bootstrap_run_id = ? AND system_id = 'orders'
            AND external_id = 'a-source'
        `, [bootstrapRunId]);
        const proposal = typeof sourceOutcome.rows[0]?.proposal === 'string'
          ? JSON.parse(
              sourceOutcome.rows[0].proposal,
            ) as Record<string, unknown>
          : sourceOutcome.rows[0]?.proposal;
        expect(proposal).not.toHaveProperty('reviewedAt');
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rejects a current review case whose evidence differs from its proposal in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-current-evidence-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source', 'poll-target', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-current-evidence-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'source-1', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["target-1"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-1"]}'),
            (?, 'fulfillment', 'target-1', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["source-1"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-1"]}')
        `, [bootstrapRunId, bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status
          ) VALUES
            (?, ?, 'orders', 'source-1', 'PARTIAL_MATCH',
             '["target-1"]', '{"version":1}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-1"]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT'),
            (?, ?, 'fulfillment', 'target-1', 'PARTIAL_MATCH',
             '["source-1"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-1"]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT')
        `, [
          `case-source-evidence-${suffix}`,
          bootstrapRunId,
          `case-target-evidence-${suffix}`,
          bootstrapRunId,
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        await expect(persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'operator@example.test',
          reason: 'reject stale review evidence',
        })).rejects.toMatchObject({
          code: 'CORRUPT_STATE',
        });

        expect(await persistence.sync.inspectBootstrap({
          processName,
        })).toMatchObject({
          revision: before.revision,
          phase: 'AWAITING_REVIEW',
          cases: [
            { externalId: 'source-1', state: 'OPEN' },
            { externalId: 'target-1', state: 'OPEN' },
          ],
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'accepts a newly current proposal while retaining invalidated provenance in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-reeligible-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source-new', 'poll-target-new', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-reeligible-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES
            (?, 'orders', 'source-new', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["target-new"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-new"]}'),
            (?, 'fulfillment', 'target-new', 'PENDING_MANUAL_REVIEW',
             'PARTIAL_MATCH', '["source-new"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-new"]}')
        `, [bootstrapRunId, bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status, decision,
            decision_reason, reviewer, decided_at,
            approved_source_polling_run_id,
            approved_target_polling_run_id, approval_valid
          ) VALUES
            (?, ?, 'orders', 'source-new', 'PARTIAL_MATCH',
             '["target-new"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["target-new"],"decisionHistory":[{"decision":"REJECT_PAIRING","reason":"invalidated by refresh","reviewer":"historical-operator","decidedAt":"2026-12-10T22:31:00.000Z","sourcePollingRunId":"poll-source-old","targetPollingRunId":"poll-target-new"}]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT',
             'REJECT_PAIRING', 'invalidated by refresh',
             'historical-operator', ?,
             'poll-source-old', 'poll-target-new', 0),
            (?, ?, 'fulfillment', 'target-new', 'PARTIAL_MATCH',
             '["source-new"]', '{"version":2}',
             '{"kind":"REVIEW_MAPPING","candidateSystemRecordIds":["source-new"],"decisionHistory":[{"decision":"REJECT_PAIRING","reason":"invalidated by refresh","reviewer":"historical-operator","decidedAt":"2026-12-10T22:31:00.000Z","sourcePollingRunId":"poll-source-old","targetPollingRunId":"poll-target-new"}]}',
             'PENDING_MANUAL_REVIEW', 'OPEN', 1, 'CURRENT',
             'REJECT_PAIRING', 'invalidated by refresh',
             'historical-operator', ?,
             'poll-source-old', 'poll-target-new', 0)
        `, [
          `case-source-${suffix}`, bootstrapRunId,
          '2026-12-10T22:31:00.000Z',
          `case-target-${suffix}`, bootstrapRunId,
          '2026-12-10T22:31:00.000Z',
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });

        const acceptance =
          await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          expectedSourcePollingRunId: 'poll-source-new',
          expectedTargetPollingRunId: 'poll-target-new',
          reviewer: 'current-operator@example.test',
          reason: 'accept refreshed evidence',
          now: new Date('2026-12-10T22:32:00.000Z'),
        });
        const accepted = acceptance.inspection;
        expect(accepted.acceptedProposalGroupCount).toBe(1);

        const history = await persistence.execute<{
          proposal: string | Record<string, unknown>;
        }>(`
          SELECT proposal
          FROM sync_bootstrap_review_cases
          WHERE bootstrap_run_id = ?
            AND system_id = 'orders'
        `, [bootstrapRunId]);
        const proposal = typeof history.rows[0]?.proposal === 'string'
          ? JSON.parse(history.rows[0].proposal) as Record<string, unknown>
          : history.rows[0]?.proposal;
        expect(proposal).toMatchObject({
          reviewer: 'current-operator@example.test',
          reviewedAt: '2026-12-10T22:32:00.000Z',
          decisionHistory: [{
            decision: 'REJECT_PAIRING',
            reason: 'invalidated by refresh',
            reviewer: 'historical-operator',
            sourcePollingRunId: 'poll-source-old',
            targetPollingRunId: 'poll-target-new',
          }],
        });
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'retains accepted proposal provenance when the same evidence is completed again in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-retained-${suffix}`;
      const sourceProposal = {
        kind: 'APPROVE_MAPPING',
        sourceSystemRecordId: 'auto-source',
        targetSystemRecordId: 'auto-target',
        candidateSystemRecordIds: ['auto-target'],
        mappingKey: 'System Record ID',
        payload: { id: 'auto-source' },
      };
      const targetProposal = {
        ...sourceProposal,
        candidateSystemRecordIds: ['auto-source'],
      };
      const sourceEvidence = {
        systemId: 'orders',
        systemRecordId: 'auto-source',
        syncLogId: 'source-log',
        pollingRunId: 'poll-source',
        normalized: { key: 'same' },
        candidates: [{
          systemId: 'fulfillment',
          systemRecordId: 'auto-target',
          syncLogId: 'target-log',
          pollingRunId: 'poll-target',
          normalized: { key: 'same' },
        }],
      };
      const targetEvidence = {
        ...sourceEvidence,
        systemId: 'fulfillment',
        systemRecordId: 'auto-target',
        syncLogId: 'target-log',
        pollingRunId: 'poll-target',
        candidates: [{
          systemId: 'orders',
          systemRecordId: 'auto-source',
          syncLogId: 'source-log',
          pollingRunId: 'poll-source',
          normalized: { key: 'same' },
        }],
      };
      const pairingDecision = {
        sourceSystemRecordId: 'auto-source',
        targetSystemRecordId: 'auto-target',
        decision: 'APPROVE_MAPPING',
        reviewer: 'original@example.test',
        reason: 'accept definite proposal',
        sourcePollingRunId: 'poll-source',
        targetPollingRunId: 'poll-target',
        reviewedAt: '2026-12-10T22:30:00.000Z',
      };
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?, 'BOOTSTRAPPING'
          )
        `, [bootstrapRunId, processName, `sync-retained-${suffix}`]);
        await persistence.execute(`
          INSERT INTO systems (id, name, type)
          VALUES
            ('orders', 'orders', 'api'),
            ('fulfillment', 'fulfillment', 'api')
        `);
        await persistence.execute(`
          INSERT INTO entities (id, name, zod_schema)
          VALUES ('order', 'order', '{}')
        `);
        await persistence.execute(`
          INSERT INTO polling_runs (
            id, system_id, entity_id, status, record_count
          ) VALUES
            ('poll-source', 'orders', 'order', 'SUCCESS', 1),
            ('poll-target', 'fulfillment', 'order', 'SUCCESS', 1)
        `);
        await persistence.execute(`
          INSERT INTO sync_logs (
            id, system_id, entity_id, external_id, payload,
            identity_projection, transfer_projection, source_representation,
            sync_run_id, polling_run_id
          ) VALUES
            ('source-log', 'orders', 'order', 'auto-source',
             '{"id":"auto-source"}', '{"key":"same"}',
             '{"id":"auto-source"}', '{}', ?, 'poll-source'),
            ('target-log', 'fulfillment', 'order', 'auto-target',
             '{"id":"auto-target"}', '{"key":"same"}', '{}', '{}',
             ?, 'poll-target')
        `, [`sync-retained-${suffix}`, `sync-retained-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status, decision,
            decision_reason, reviewer, decided_at,
            approved_source_polling_run_id,
            approved_target_polling_run_id, approval_valid
          ) VALUES
            (?, ?, 'orders', 'auto-source', 'EXACT_MATCH',
             '["auto-target"]', ?, ?, 'AUTO_MATCH', 'RESOLVED', 0, 'CURRENT',
             'APPROVE_MAPPING', 'accept definite proposal',
             'original@example.test', ?, 'poll-source', 'poll-target', 1),
            (?, ?, 'fulfillment', 'auto-target', 'EXACT_MATCH',
             '["auto-source"]', ?, ?, 'AUTO_MATCH', 'RESOLVED', 0, 'CURRENT',
             'APPROVE_MAPPING', 'accept definite proposal',
             'original@example.test', ?, 'poll-source', 'poll-target', 1)
        `, [
          `case-retained-source-${suffix}`,
          bootstrapRunId,
          JSON.stringify(sourceEvidence),
          JSON.stringify({
            ...sourceProposal,
            reviewer: 'original@example.test',
            reason: 'accept definite proposal',
            reviewedAt: '2026-12-10T22:30:00.000Z',
            approvedSourceSystemRecordId: 'auto-source',
            approvedTargetSystemRecordId: 'auto-target',
            pairingDecisions: [pairingDecision],
          }),
          '2026-12-10T22:30:00.000Z',
          `case-retained-target-${suffix}`,
          bootstrapRunId,
          JSON.stringify(targetEvidence),
          JSON.stringify({
            ...targetProposal,
            reviewer: 'original@example.test',
            reason: 'accept definite proposal',
            reviewedAt: '2026-12-10T22:30:00.000Z',
            approvedSourceSystemRecordId: 'auto-source',
            approvedTargetSystemRecordId: 'auto-target',
            pairingDecisions: [pairingDecision],
          }),
          '2026-12-10T22:30:00.000Z',
        ]);
        const before = await persistence.sync.inspectBootstrap({
          processName,
        });
        const completed = await persistence.sync.completeBootstrap({
          processName,
          bootstrapRunId,
          expectedRevision: before.revision,
          report: {
            bootstrapRunId,
            processName,
            sourceSystemId: 'orders',
            targetSystemId: 'fulfillment',
            syncRunId: `sync-retained-${suffix}`,
            sourcePollingRunId: 'poll-source',
            targetPollingRunId: 'poll-target',
            status: 'SUCCESS',
            records: [{
              systemId: 'orders',
              externalId: 'auto-source',
              outcome: 'AUTO_MATCH',
              reason: 'EXACT_MATCH',
              candidateIds: ['auto-target'],
            }, {
              systemId: 'fulfillment',
              externalId: 'auto-target',
              outcome: 'AUTO_MATCH',
              reason: 'EXACT_MATCH',
              candidateIds: ['auto-source'],
            }],
            counts: {
              total: 2,
              autoMatches: 2,
              plannedCreates: 0,
              unmanaged: 0,
              pendingManualReview: 0,
            },
          },
        });

        expect(completed.cases).toEqual([
          expect.objectContaining({
            externalId: 'auto-source',
            state: 'RESOLVED',
          }),
          expect.objectContaining({
            externalId: 'auto-target',
            state: 'RESOLVED',
          }),
        ]);
        const repeated = await persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId,
          expectedRevision: completed.revision,
          expectedSourcePollingRunId: 'poll-source',
          expectedTargetPollingRunId: 'poll-target',
          reviewer: 'replacement@example.test',
          reason: 'do not overwrite provenance',
        });
        expect(repeated.inspection).toMatchObject({
          acceptedProposalGroupCount: 0,
          userDecidedSkipCount: 1,
        });
        const retained = await persistence.execute<{
          reviewer: string;
          proposal: string | Record<string, unknown>;
        }>(`
          SELECT reviewer, proposal
          FROM sync_bootstrap_review_cases
          WHERE bootstrap_run_id = ?
        `, [bootstrapRunId]);
        for (const row of retained.rows) {
          const proposal = typeof row.proposal === 'string'
            ? JSON.parse(row.proposal) as Record<string, unknown>
            : row.proposal;
          expect(row.reviewer).toBe('original@example.test');
          expect(proposal.reviewedAt).toBe('2026-12-10T22:30:00.000Z');
        }
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'skips an active target-only decision after a source-only refresh in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const bootstrapRunId = `bootstrap-target-only-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status
          ) VALUES (
            ?, ?, 'orders', 'fulfillment', 'order', ?,
            'poll-source-new', 'poll-target-kept', 'AWAITING_REVIEW'
          )
        `, [bootstrapRunId, processName, `sync-target-only-${suffix}`]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES (
            ?, 'fulfillment', 'target-only', 'UNMANAGED', 'TARGET_ONLY',
            '[]', '{"record":"target-only"}',
            '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED","systemRecordId":"target-only","approvedClassification":"UNMANAGED"}'
          )
        `, [bootstrapRunId]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_review_cases (
            id, bootstrap_run_id, system_id, external_id, reason,
            candidate_ids, evidence, proposal, outcome, state,
            required_for_activation, snapshot_status, decision,
            decision_reason, reviewer, decided_at,
            approved_source_polling_run_id,
            approved_target_polling_run_id, approval_valid
          ) VALUES (
            ?, ?, 'fulfillment', 'target-only', 'TARGET_ONLY',
            '[]', '{"record":"target-only"}',
            '{"kind":"CLASSIFY_TARGET","classification":"UNMANAGED","systemRecordId":"target-only","approvedClassification":"UNMANAGED","reviewer":"original@example.test","reason":"retain target decision","reviewedAt":"2026-12-10T22:30:00.000Z"}',
            'UNMANAGED', 'RESOLVED', 1, 'CURRENT',
            'CLASSIFY_TARGET_ONLY', 'retain target decision',
            'original@example.test', ?,
            'poll-source-old', 'poll-target-kept', 1
          )
        `, [
          `case-target-only-${suffix}`,
          bootstrapRunId,
          '2026-12-10T22:30:00.000Z',
        ]);
        const before = await persistence.sync.inspectBootstrap({ processName });

        const result =
          await persistence.sync.executeBootstrapOperatorCommand({
            kind: 'APPROVE_ALL',
            processName,
            bootstrapRunId,
            expectedRevision: before.revision,
            expectedSourcePollingRunId: 'poll-source-new',
            expectedTargetPollingRunId: 'poll-target-kept',
            reviewer: 'replacement@example.test',
            reason: 'do not replace active target decision',
          });
        expect(result.inspection).toMatchObject({
          acceptedProposalGroupCount: 0,
          userDecidedSkipCount: 1,
        });
        const persisted = await persistence.execute<{
          reviewer: string;
          decided_at: string | Date;
        }>(`
          SELECT reviewer, decided_at
          FROM sync_bootstrap_review_cases
          WHERE bootstrap_run_id = ?
        `, [bootstrapRunId]);
        expect(persisted.rows[0]?.reviewer).toBe('original@example.test');
      } finally {
        await persistence.close();
      }
    },
  );

  it.each(allAppDatabaseCases())(
    'rejects bulk acceptance for a superseded run in $driver',
    async (testCase) => {
      const suffix = crypto.randomUUID();
      const processName = `orders-to-fulfillment-${suffix}`;
      const oldRunId = `bootstrap-old-${suffix}`;
      const persistence = await openTestAppPersistence(testCase);
      try {
        await persistence.execute(`
          INSERT INTO sync_bootstrap_runs (
            id, process_name, source_system_id, target_system_id, entity_id,
            sync_run_id, source_polling_run_id, target_polling_run_id,
            status, started_at
          ) VALUES
            (?, ?, 'orders', 'fulfillment', 'order', ?,
             'poll-old-source', 'poll-old-target', 'AWAITING_REVIEW',
             '2026-01-01 00:00:00'),
            (?, ?, 'orders', 'fulfillment', 'order', ?,
             'poll-new-source', 'poll-new-target', 'AWAITING_REVIEW',
             '2026-01-02 00:00:00')
        `, [
          oldRunId,
          processName,
          `sync-old-${suffix}`,
          `bootstrap-new-${suffix}`,
          processName,
          `sync-new-${suffix}`,
        ]);
        await persistence.execute(`
          INSERT INTO sync_bootstrap_outcomes (
            bootstrap_run_id, system_id, external_id, outcome, reason,
            candidate_ids, evidence, proposal
          ) VALUES (
            ?, 'orders', 'old-create', 'PLANNED_CREATE', 'NO_MATCH',
            '[]', '{}', '{"kind":"CREATE"}'
          )
        `, [oldRunId]);
        const oldRun = await persistence.sync.inspectBootstrap({
          processName,
          bootstrapRunId: oldRunId,
        });

        await expect(persistence.sync.executeBootstrapOperatorCommand({
          kind: 'APPROVE_ALL',
          processName,
          bootstrapRunId: oldRunId,
          expectedRevision: oldRun.revision,
          expectedSourcePollingRunId: 'poll-old-source',
          expectedTargetPollingRunId: 'poll-old-target',
          reviewer: 'operator@example.test',
          reason: 'accept only the latest run',
        })).rejects.toMatchObject({
          code: 'STALE_EVIDENCE',
        });

        expect(await persistence.sync.inspectBootstrap({
          processName,
          bootstrapRunId: oldRunId,
        })).toMatchObject({
          phase: 'AWAITING_REVIEW',
          cases: [],
        });
      } finally {
        await persistence.close();
      }
    },
  );
});
