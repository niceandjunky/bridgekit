// SPDX-License-Identifier: Apache-2.0
import {
  ApiDriver,
  defineHostContribution,
  staticBearerAuthentication,
} from '../../index.js';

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
    processOutputSchema: {
      type: 'object',
      required: ['operation', 'payload'],
      additionalProperties: false,
      properties: {
        operation: { const: 'synthetic.createRecord' },
        payload: {
          type: 'object',
          required: ['recordId'],
          additionalProperties: false,
          properties: {
            recordId: { type: 'string', minLength: 1 },
          },
        },
      },
    },
    driverInputSchema: {
      type: 'object',
      required: [
        'targetSystem',
        'operation',
        'payload',
        'idempotencyKey',
      ],
      additionalProperties: false,
      properties: {
        targetSystem: { const: 'destination' },
        operation: { const: 'synthetic.createRecord' },
        payload: {
          type: 'object',
          required: ['recordId'],
          additionalProperties: false,
          properties: {
            recordId: { type: 'string', minLength: 1 },
          },
        },
        idempotencyKey: { type: 'string', minLength: 1 },
      },
    },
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
