// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type {
  HostContributionInput,
} from '../../engine/contracts/host-contribution.js';

const contribution: HostContributionInput = {
  operations: [{
    operation: 'host.provisionMember',
    processOutputSchema: z.toJSONSchema(z.object({
      operation: z.literal('host.provisionMember'),
      payload: z.object({ memberId: z.string().min(1) }),
    })),
    driverInputSchema: z.toJSONSchema(z.object({
      operation: z.literal('host.provisionMember'),
      payload: z.object({ memberId: z.string().min(1) }),
    })),
  }],
  processes: [{
    name: 'host-provision-member',
    sourceSystem: 'hr',
    event: 'member-created',
    targetSystem: 'learning',
    process: {
      prepare: (trigger) => trigger.payload,
      transform: (_trigger, prepared) => ({
        operation: 'host.provisionMember',
        payload: {
          memberId: (
            prepared as {
              data: { memberId: string };
            }
          ).data.memberId,
        },
      }),
    },
  }],
};

export default contribution;
