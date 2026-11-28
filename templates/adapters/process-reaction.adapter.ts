// SPDX-License-Identifier: Apache-2.0
/**
 * Process Reaction Adapter template
 *
 * Copy this file into the destination System's process directory:
 *   src/systems/<target-system>/processes/<source-event>-to-<target-system>.ts
 *
 * Then replace the example names, schema, preparation work, and output below.
 * Keep domain validation and transformation in the System area. Delivery,
 * retries, transport, and TAR persistence remain engine or Driver concerns.
 */

import { z } from 'zod';
import type {
  HostProcessContribution,
} from '../../../engine/contracts/host-contribution.js';
import type {
  ProcessReaction,
  ProcessReactionContext,
  ProcessReactionTrigger,
} from '../../../engine/contracts/process-reaction.js';

const sourcePayloadSchema = z.object({
  externalId: z.string().min(1),
  // Add the source Business Event's validated fields here.
});

type SourcePayload = z.infer<typeof sourcePayloadSchema>;

interface PreparedAction {
  source: SourcePayload;
}

const sourceEvent = {
  sourceSystem: 'source',
  event: 'source-event',
} as const;

export class SourceEventToTargetAdapter
  implements ProcessReaction<PreparedAction> {
  public readonly name = 'source-event-to-target';
  public readonly targetSystem = 'target';

  public async prepare(
    trigger: ProcessReactionTrigger,
    _context: ProcessReactionContext,
  ): Promise<PreparedAction> {
    // Resolve required identity references through context.appClient here.
    // Keep I/O and other asynchronous preparation out of transform.
    return {
      source: sourcePayloadSchema.parse(trigger.payload),
    };
  }

  public transform(
    _trigger: ProcessReactionTrigger,
    prepared: PreparedAction,
    _context: ProcessReactionContext,
  ) {
    // transform must be deterministic. It creates exactly one output per call;
    // return a registered operation key and its opaque validated payload.
    return {
      operation: 'target.operation',
      payload: {
        externalId: prepared.source.externalId,
      },
    };
  }
}

export function createSourceEventToTargetProcess(): HostProcessContribution {
  return {
    name: 'source-event-to-target',
    ...sourceEvent,
    targetSystem: 'target',
    process: new SourceEventToTargetAdapter(),
  };
}

export const sourceEventToTargetProcess =
  createSourceEventToTargetProcess();

/**
 * After copying:
 * 1. Register the contribution in the host contribution's processes array.
 * 2. Register and validate the operation and destination payload contract.
 * 3. Add focused Vitest coverage beside the copied Process Reaction.
 * 4. Run:
 *      MOCK_OUTBOUND=true npx vitest run <path-to-test-file>
 *      npm run type-check
 *      npm run lint
 */
