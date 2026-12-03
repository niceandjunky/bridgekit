// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';
import type { HostContributionInput } from '../../src/contracts/host-contribution.js';

const contribution = {
  operations: [{
    operation: 'host.provisionMember',
    processOutputSchema: z.toJSONSchema(z.object({
      operation: z.literal('host.provisionMember'),
      payload: z.object({ memberId: z.string().min(1) }),
    })),
    driverInputSchema: z.toJSONSchema(z.object({
      targetSystem: z.literal('destination'),
      operation: z.literal('host.provisionMember'),
      payload: z.object({ memberId: z.string().min(1) }),
      idempotencyKey: z.string().min(1),
    })),
  }],
  processes: [{
    name: 'host-provision-member',
    sourceSystem: 'origin',
    event: 'member-created',
    targetSystem: 'destination',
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
  drivers: [{
    name: 'host-destination-api',
    system: 'destination',
    connectionType: 'api',
    requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
    factory: () => ({
      deliver: async () => ({
        status: 'success',
        externalId: 'host-member-1',
        transportMetadata: {
          httpStatus: 201,
          body: { id: 'host-member-1' },
        },
      }),
    }),
  }],
} satisfies HostContributionInput;

export default contribution;
