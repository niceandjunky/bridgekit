// SPDX-License-Identifier: Apache-2.0
import {
  defineHostContribution,
} from '@niceandjunky/bridgekit-engine';
import {
  ApiDriver,
  staticBearerAuthentication,
} from '@niceandjunky/bridgekit-baseline';
import { z } from 'zod';

const recordPayloadSchema = z.object({
  recordId: z.string().min(1),
});

const contribution = defineHostContribution({
  systems: [{
    name: 'source',
    label: 'Source',
    role: 'source',
  }, {
    name: 'destination',
    label: 'Destination',
    role: 'destination',
  }],
  operations: [{
    operation: 'synthetic.createRecord',
    processOutputSchema: z.toJSONSchema(z.object({
      operation: z.literal('synthetic.createRecord'),
      payload: recordPayloadSchema,
    })),
    driverInputSchema: z.toJSONSchema(z.object({
      targetSystem: z.literal('destination'),
      operation: z.literal('synthetic.createRecord'),
      payload: recordPayloadSchema,
      idempotencyKey: z.string().min(1),
    })),
  }],
  processes: [{
    name: 'synthetic-create-record',
    sourceSystem: 'source',
    event: 'record-created',
    targetSystem: 'destination',
    process: {
      prepare: (trigger) => trigger.payload,
      transform: (_trigger, prepared) => ({
        operation: 'synthetic.createRecord',
        payload: {
          recordId: (
            prepared as {
              data: { recordId: string };
            }
          ).data.recordId,
        },
      }),
    },
  }],
  drivers: [{
    name: 'destination-api',
    system: 'destination',
    connectionType: 'api',
    requiredRuntimeConfiguration: ['apiUrl', 'apiToken'],
    factory: ({ connection, mockOutbound }) => {
      if (connection.type !== 'api') {
        throw new Error('Destination requires an API connection');
      }
      const transport = new ApiDriver({
        baseUrl: connection.apiUrl,
        authentication: staticBearerAuthentication(connection.apiToken),
        mockOutbound,
      });
      return {
        deliver: async (request) => {
          const response = await transport.request<{ id?: string }>({
            path: '/records',
            method: 'POST',
            body: request.payload,
          });
          if (response.httpStatus < 200 || response.httpStatus >= 300) {
            return {
              status: response.httpStatus < 500
                ? 'terminal_failure'
                : 'retryable_failure',
              message: `Destination returned ${response.httpStatus}`,
              transportMetadata: {
                httpStatus: response.httpStatus,
              },
            };
          }
          return {
            status: 'success',
            externalId: response.body.id,
            transportMetadata: {
              httpStatus: response.httpStatus,
              body: response.body,
            },
          };
        },
      };
    },
  }],
});

export default contribution;
