// SPDX-License-Identifier: Apache-2.0
import type {
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
} from './app-persistence-contract.js';

export interface ResolveCanonicalIdentityInput {
  readonly entityId: string;
  readonly systemId: string;
  readonly externalId: string;
}

export interface ResolveTargetMappingInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
}

export interface ReplaceMappingInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly systemId: string;
  readonly externalId: string;
}

export interface ArchiveMappingInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly systemId: string;
}

export interface ArchiveMappingByExternalIdInput {
  readonly entityId: string;
  readonly systemId: string;
  readonly externalId: string;
}

export type LoadMappedTargetStateInput = ResolveTargetMappingInput;

export interface RecordDeliveredProjectionInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly targetSystemId: string;
  readonly projection: Readonly<Record<string, unknown>>;
}

export interface UpdateDesiredProjectionInput {
  readonly entityId: string;
  readonly internalId: string;
  readonly sourceSystemId: string;
  readonly sourceExternalId: string;
  readonly targetSystemId: string;
  readonly projection: Readonly<Record<string, unknown>>;
  readonly sourcePresent: boolean;
  readonly pollingRunId: string;
  readonly sourceVersionKind?: 'timestamp' | 'integer';
  readonly sourceVersion?: string;
  readonly desireGeneration: number;
  readonly deliveredProjection?: Readonly<Record<string, unknown>>;
}

export interface EngineMappedTargetState {
  readonly externalId: string;
  readonly deliveredProjection: Record<string, unknown> | undefined;
}

export interface EngineDesiredProjectionState {
  readonly deliveredProjection: Record<string, unknown> | undefined;
  readonly deliveredAt: string | undefined;
}

export interface PersistDesiredProjectionInput
  extends UpdateDesiredProjectionInput {
  readonly deliveredAt?: string;
}

export interface EngineActiveMapping {
  readonly internalId: string;
  readonly externalId: string;
}

export interface EngineMappingReplacement<
  Mapping extends EngineActiveMapping = EngineActiveMapping,
> {
  readonly archive: readonly Mapping[];
  readonly mapping: ReplaceMappingInput | undefined;
}

export function planEngineMappingReplacement<
  Mapping extends EngineActiveMapping,
>(
  input: ReplaceMappingInput,
  activeMappings: readonly Mapping[],
): EngineMappingReplacement<Mapping> | undefined {
  const matching = activeMappings.find((mapping) =>
    mapping.internalId === input.internalId &&
    mapping.externalId === input.externalId,
  );
  const archive = matching === undefined
    ? activeMappings
    : activeMappings.filter((mapping) => mapping !== matching);
  if (matching !== undefined && archive.length === 0) return undefined;
  return {
    archive,
    mapping: matching === undefined ? input : undefined,
  }
}

export function selectEngineSupersededMappingIds<
  Mapping extends {
    readonly id: string;
    readonly internalId: string;
  },
>(
  mappings: readonly Mapping[],
  desiredInternalIds: ReadonlySet<string>,
  hasReconciliationOutcome: boolean,
): string[] {
  return mappings
    .filter((mapping) =>
      !hasReconciliationOutcome || !desiredInternalIds.has(mapping.internalId))
    .map(({ id }) => id);
}

export interface SyncEngineIdentityState {
  resolveCanonicalIdentity(
    input: ResolveCanonicalIdentityInput,
  ): string | undefined;
  resolveTargetMapping(input: ResolveTargetMappingInput): string | undefined;
  loadMappedTargetState(
    input: LoadMappedTargetStateInput,
  ): EngineMappedTargetState | undefined;
  replaceMapping(input: ReplaceMappingInput): void;
  archiveMapping(input: ArchiveMappingInput): void;
  archiveMappingByExternalId(input: ArchiveMappingByExternalIdInput): void;
  recordDeliveredProjection(input: RecordDeliveredProjectionInput): void;
  updateDesiredProjection(input: UpdateDesiredProjectionInput): void;
}

export interface AsyncEngineIdentityState {
  resolveCanonicalIdentity(
    input: ResolveCanonicalIdentityInput,
  ): Promise<string | undefined>;
  resolveTargetMapping(
    input: ResolveTargetMappingInput,
  ): Promise<string | undefined>;
  loadMappedTargetState(
    input: LoadMappedTargetStateInput,
  ): Promise<EngineMappedTargetState | undefined>;
  replaceMapping(input: ReplaceMappingInput): Promise<void>;
  archiveMapping(input: ArchiveMappingInput): Promise<void>;
  archiveMappingByExternalId(
    input: ArchiveMappingByExternalIdInput,
  ): Promise<void>;
  recordDeliveredProjection(
    input: RecordDeliveredProjectionInput,
  ): Promise<void>;
  updateDesiredProjection(input: UpdateDesiredProjectionInput): Promise<void>;
}

export interface SyncEngineIdentityStateAdapter
  extends Omit<SyncEngineIdentityState, 'updateDesiredProjection'> {
  loadDesiredProjectionState(
    input: LoadMappedTargetStateInput,
  ): EngineDesiredProjectionState | undefined;
  persistDesiredProjection(input: PersistDesiredProjectionInput): void;
}

export interface AsyncEngineIdentityStateAdapter
  extends Omit<AsyncEngineIdentityState, 'updateDesiredProjection'> {
  loadDesiredProjectionState(
    input: LoadMappedTargetStateInput,
  ): Promise<EngineDesiredProjectionState | undefined>;
  persistDesiredProjection(
    input: PersistDesiredProjectionInput,
  ): Promise<void>;
}

export type AsyncEngineDesiredProjectionAdapter = Pick<
  AsyncEngineIdentityStateAdapter,
  'loadDesiredProjectionState' | 'persistDesiredProjection'
>;

const ENGINE_IDENTITY_STATE_REGISTRATION = Symbol.for(
  '@niceandjunky/bridgekit/engine-identity-state-registration',
);

type EngineIdentityStateRegistration =
  | {
      readonly kind: 'sync';
      readonly adapter: SyncEngineIdentityStateAdapter;
    }
  | {
      readonly kind: 'async';
      readonly adapter: AsyncEngineIdentityStateAdapter;
    };

type EngineIdentityStateRegisteredHost = {
  [key: symbol]: EngineIdentityStateRegistration | undefined;
};

export function registerSyncEngineIdentityState(
  host: object,
  adapter: SyncEngineIdentityStateAdapter,
): SyncEngineIdentityState {
  registerEngineIdentityState(host, { kind: 'sync', adapter });
  return createSyncEngineIdentityState(adapter);
}

export function registerAsyncEngineIdentityState(
  host: object,
  adapter: AsyncEngineIdentityStateAdapter,
): AsyncEngineIdentityState {
  registerEngineIdentityState(host, { kind: 'async', adapter });
  return createAsyncEngineIdentityState(adapter);
}

export function getSyncEngineIdentityState(
  host: AppPersistence,
): SyncEngineIdentityState {
  const registration = getEngineIdentityStateRegistration(host);
  if (registration?.kind !== 'sync') {
    throw new Error('Synchronous Engine identity state is not registered');
  }
  return createSyncEngineIdentityState(registration.adapter);
}

export function getAsyncEngineIdentityState(
  host: AsyncAppPersistence | AsyncAppPersistenceTransaction,
): AsyncEngineIdentityState {
  const registration = getEngineIdentityStateRegistration(host);
  if (registration?.kind !== 'async') {
    throw new Error('Asynchronous Engine identity state is not registered');
  }
  return createAsyncEngineIdentityState(registration.adapter);
}

export function hasSyncEngineIdentityState(host: object): boolean {
  return getEngineIdentityStateRegistration(host)?.kind === 'sync';
}

export function hasAsyncEngineIdentityState(host: object): boolean {
  return getEngineIdentityStateRegistration(host)?.kind === 'async';
}

export function createSyncEngineIdentityState(
  adapter: SyncEngineIdentityStateAdapter,
): SyncEngineIdentityState {
  return {
    ...adapter,
    updateDesiredProjection: (input) => {
      updateDesiredProjection(adapter, input);
    },
  };
}

export function createAsyncEngineIdentityState(
  adapter: AsyncEngineIdentityStateAdapter,
): AsyncEngineIdentityState {
  return {
    ...adapter,
    updateDesiredProjection: async (input) => {
      await updateDesiredProjectionAsync(adapter, input);
    },
  };
}

function updateDesiredProjection(
  adapter: SyncEngineIdentityStateAdapter,
  input: UpdateDesiredProjectionInput,
): void {
  const previous = adapter.loadDesiredProjectionState(input);
  adapter.persistDesiredProjection(
    desiredProjectionPersistenceInput(input, previous),
  );
}

export async function updateAsyncEngineDesiredProjection(
  adapter: AsyncEngineDesiredProjectionAdapter,
  input: UpdateDesiredProjectionInput,
): Promise<void> {
  const previous = await adapter.loadDesiredProjectionState(input);
  await adapter.persistDesiredProjection(
    desiredProjectionPersistenceInput(input, previous),
  );
}

async function updateDesiredProjectionAsync(
  adapter: AsyncEngineIdentityStateAdapter,
  input: UpdateDesiredProjectionInput,
): Promise<void> {
  await updateAsyncEngineDesiredProjection(adapter, input);
}

function desiredProjectionPersistenceInput(
  input: UpdateDesiredProjectionInput,
  previous: EngineDesiredProjectionState | undefined,
): PersistDesiredProjectionInput {
  const deliveredProjection = input.deliveredProjection
    ?? previous?.deliveredProjection;
  const deliveredAt = input.deliveredProjection === undefined
    ? previous?.deliveredAt
    : new Date().toISOString();
  return {
    ...input,
    ...(deliveredProjection === undefined
      ? {}
      : { deliveredProjection }),
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
  };
}

function registerEngineIdentityState(
  host: object,
  registration: EngineIdentityStateRegistration,
): void {
  Object.defineProperty(host, ENGINE_IDENTITY_STATE_REGISTRATION, {
    configurable: true,
    value: registration,
  });
}

function getEngineIdentityStateRegistration(
  host: object,
): EngineIdentityStateRegistration | undefined {
  return (host as EngineIdentityStateRegisteredHost)[
    ENGINE_IDENTITY_STATE_REGISTRATION
  ];
}
