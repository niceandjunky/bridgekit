// SPDX-License-Identifier: Apache-2.0
import {
  createEngine,
  defineCanonicalEntity,
  defineEngineConfiguration,
  defineHostContribution,
  defineIntegrationDefinition,
  defineSystem,
  defineSystemEntityContract,
  FastifyBreeRuntimeHost,
  type EngineConfigurationInput,
} from '@niceandjunky/bridgekit-engine';
import {
  staticBearerAuthentication,
} from '@niceandjunky/bridgekit-baseline';

const sourceSystem = defineSystem({
  name: 'source',
  label: 'Source System',
  role: 'source',
});

const orderEntity = defineCanonicalEntity({
  name: 'Order',
  tableName: 'orders',
  fields: [{
    name: 'reference',
    type: 'string',
    persistence: 'persistent',
    authoritativeSystems: ['source'],
  }],
  relationships: [],
});

const sourceOrderContract = defineSystemEntityContract({
  name: 'source-order',
  version: '1.0.0',
  system: sourceSystem.name,
  entity: orderEntity.name,
  fields: [{
    name: 'reference',
    localPath: 'reference',
    canonicalPath: 'Order.reference',
    correspondence: 'direct',
    direction: 'inbound',
  }],
  relationships: [],
});

const hostContribution = defineHostContribution({
  systems: [sourceSystem],
  canonicalEntities: [orderEntity],
  contracts: [sourceOrderContract],
});

const integration = defineIntegrationDefinition({
  systems: hostContribution.systems,
  canonicalEntities: hostContribution.canonicalEntities,
  contracts: hostContribution.contracts,
});

const engineConfigurationInput = {
  policy: {
    role: 'http',
    processingIntervalSeconds: 60,
    triggerProcessingMaxAttempts: 3,
    actionDeliveryMaxAttempts: 3,
    stuckThresholdSeconds: 300,
    cleanupIntervalSeconds: 60,
    retentionDays: 30,
    syncLogRetentionDays: 7,
    mockOutbound: true,
  },
  appDatabase: {
    type: 'sqlite',
    connectionString: ':memory:',
  },
  systemConnections: {},
  integration: {
    systems: integration.systems,
    canonicalEntities: integration.canonicalEntities,
    contracts: integration.contracts,
  },
} satisfies EngineConfigurationInput;

const runtimeHost = new FastifyBreeRuntimeHost({
  host: '127.0.0.1',
  port: 0,
});
const engine = createEngine(
  defineEngineConfiguration(engineConfigurationInput),
  runtimeHost,
);
const authentication = staticBearerAuthentication('packed-consumer-token');

await engine.start();
await engine.stop();

console.log(
  `${sourceSystem.name}:${typeof authentication === 'function' ? 'baseline' : 'missing'}`,
);
