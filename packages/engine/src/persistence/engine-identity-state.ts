// SPDX-License-Identifier: Apache-2.0
import type {
  AsyncAppPersistenceIdentityOperations,
  AppPersistence,
  AsyncAppPersistence,
  AsyncAppPersistenceTransaction,
  SyncAppPersistenceIdentityOperations,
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

export interface PersistDeliveredProjectionInput
  extends RecordDeliveredProjectionInput {
  readonly deliveredAt: string;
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

export interface EngineStoredActiveMapping extends EngineActiveMapping {
  readonly id: string;
}

interface EngineStoredInactiveMapping {
  readonly id: string;
}

export type EngineMappingArchivalInput =
  | ArchiveMappingInput
  | ArchiveMappingByExternalIdInput;

type EngineMappingPersistenceMode = 'sync' | 'async';

type EngineMappingPersistenceResult<
  Mode extends EngineMappingPersistenceMode,
  Result,
> = Mode extends 'async' ? Promise<Result> : Result;

export interface EngineMappingPersistenceTransactionEffects<
  Mode extends EngineMappingPersistenceMode,
> {
  loadActiveMappings(
    input: ReplaceMappingInput,
  ): EngineMappingPersistenceResult<
    Mode,
    readonly EngineStoredActiveMapping[]
  >;
  loadActiveMappingsForArchival?(
    input: EngineMappingArchivalInput,
  ): EngineMappingPersistenceResult<
    Mode,
    readonly EngineStoredActiveMapping[]
  >;
  archiveMappings(
    mappingIds: readonly string[],
  ): EngineMappingPersistenceResult<Mode, void>;
  loadInactiveMapping(
    input: ReplaceMappingInput,
  ): EngineMappingPersistenceResult<
    Mode,
    EngineStoredInactiveMapping | undefined
  >;
  reactivateMapping(
    mappingId: string,
  ): EngineMappingPersistenceResult<Mode, void>;
  insertMapping(
    input: ReplaceMappingInput,
  ): EngineMappingPersistenceResult<Mode, void>;
}

export interface SyncEngineMappingPersistenceEffects {
  readonly mode: 'sync';
  transaction(
    operation: (
      transaction: EngineMappingPersistenceTransactionEffects<'sync'>,
    ) => void,
  ): void;
}

export interface AsyncEngineMappingPersistenceEffects {
  readonly mode: 'async';
  transaction(
    operation: (
      transaction: EngineMappingPersistenceTransactionEffects<'async'>,
    ) => Promise<void>,
  ): Promise<void>;
}

type EngineMappingPersistenceMaybePromise<Result> =
  | Result
  | Promise<Result>;

interface EngineMappingPersistenceSequenceEffects {
  loadActiveMappings(
    input: ReplaceMappingInput,
  ): EngineMappingPersistenceMaybePromise<
    readonly EngineStoredActiveMapping[]
  >;
  loadActiveMappingsForArchival?(
    input: EngineMappingArchivalInput,
  ): EngineMappingPersistenceMaybePromise<
    readonly EngineStoredActiveMapping[]
  >;
  archiveMappings(
    mappingIds: readonly string[],
  ): EngineMappingPersistenceMaybePromise<void>;
  loadInactiveMapping(
    input: ReplaceMappingInput,
  ): EngineMappingPersistenceMaybePromise<
    EngineStoredInactiveMapping | undefined
  >;
  reactivateMapping(
    mappingId: string,
  ): EngineMappingPersistenceMaybePromise<void>;
  insertMapping(
    input: ReplaceMappingInput,
  ): EngineMappingPersistenceMaybePromise<void>;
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

export function executeEngineMappingReplacement(
  input: ReplaceMappingInput,
  effects: SyncEngineMappingPersistenceEffects,
): void;
export function executeEngineMappingReplacement(
  input: ReplaceMappingInput,
  effects: AsyncEngineMappingPersistenceEffects,
): Promise<void>;
export function executeEngineMappingReplacement(
  input: ReplaceMappingInput,
  effects:
    | SyncEngineMappingPersistenceEffects
    | AsyncEngineMappingPersistenceEffects,
): void | Promise<void> {
  if (effects.mode === 'sync') {
    return effects.transaction((transaction) => {
      assertSyncEngineMappingPersistenceResult(
        executeEngineMappingReplacementSequence(input, transaction),
      );
    });
  }
  return effects.transaction(async (transaction) => {
    await executeEngineMappingReplacementSequence(input, transaction);
  });
}

export function executeEngineMappingArchival(
  input: EngineMappingArchivalInput,
  effects: SyncEngineMappingPersistenceEffects,
): void;
export function executeEngineMappingArchival(
  input: EngineMappingArchivalInput,
  effects: AsyncEngineMappingPersistenceEffects,
): Promise<void>;
export function executeEngineMappingArchival(
  input: EngineMappingArchivalInput,
  effects:
    | SyncEngineMappingPersistenceEffects
    | AsyncEngineMappingPersistenceEffects,
): void | Promise<void> {
  if (effects.mode === 'sync') {
    return effects.transaction((transaction) => {
      assertSyncEngineMappingPersistenceResult(
        executeEngineMappingArchivalSequence(input, transaction),
      );
    });
  }
  return effects.transaction(async (transaction) => {
    await executeEngineMappingArchivalSequence(input, transaction);
  });
}

function executeEngineMappingReplacementSequence(
  input: ReplaceMappingInput,
  transaction: EngineMappingPersistenceSequenceEffects,
): EngineMappingPersistenceMaybePromise<void> {
  return continueEngineMappingPersistence(
    transaction.loadActiveMappings(input),
    (active) => {
      const replacement = planEngineMappingReplacement(input, active);
      if (replacement === undefined) return;
      return continueEngineMappingPersistence(
        replacement.archive.length === 0
          ? undefined
          : transaction.archiveMappings(
              replacement.archive.map(({ id }) => id),
            ),
        () => {
          const mapping = replacement.mapping;
          if (mapping === undefined) return;
          return continueEngineMappingPersistence(
            transaction.loadInactiveMapping(mapping),
            (inactive) => inactive === undefined
              ? transaction.insertMapping(mapping)
              : transaction.reactivateMapping(inactive.id),
          );
        },
      );
    },
  );
}

function executeEngineMappingArchivalSequence(
  input: EngineMappingArchivalInput,
  transaction: EngineMappingPersistenceSequenceEffects,
): EngineMappingPersistenceMaybePromise<void> {
  const loadActiveMappings = transaction.loadActiveMappingsForArchival;
  if (loadActiveMappings === undefined) {
    throw new Error(
      'Engine Mapping persistence effects do not support archival',
    );
  }
  return continueEngineMappingPersistence(
    loadActiveMappings(input),
    (active) => {
      if (active.length === 0) return;
      return transaction.archiveMappings(active.map(({ id }) => id));
    },
  );
}

function continueEngineMappingPersistence<Result, Next>(
  value: EngineMappingPersistenceMaybePromise<Result>,
  next: (result: Result) => EngineMappingPersistenceMaybePromise<Next>,
): EngineMappingPersistenceMaybePromise<Next> {
  if (value instanceof Promise) {
    return value.then(next);
  }
  return next(value);
}

function assertSyncEngineMappingPersistenceResult(
  result: EngineMappingPersistenceMaybePromise<void>,
): void {
  if (result instanceof Promise) {
    throw new Error(
      'Synchronous Engine Mapping effects returned a Promise',
    );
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

type EngineIdentityPersistenceMode = 'sync' | 'async';

type EngineIdentityPersistenceResult<
  Mode extends EngineIdentityPersistenceMode,
  Result,
> = Mode extends 'async' ? Promise<Result> : Result;

interface EngineIdentityPersistenceEffects<
  Mode extends EngineIdentityPersistenceMode,
> {
  resolveCanonicalIdentity(
    input: ResolveCanonicalIdentityInput,
  ): EngineIdentityPersistenceResult<Mode, string | undefined>;
  resolveTargetMapping(
    input: ResolveTargetMappingInput,
  ): EngineIdentityPersistenceResult<Mode, string | undefined>;
  loadMappedTargetState(
    input: LoadMappedTargetStateInput,
  ): EngineIdentityPersistenceResult<
    Mode,
    EngineMappedTargetState | undefined
  >;
  replaceMapping(
    input: ReplaceMappingInput,
  ): EngineIdentityPersistenceResult<Mode, void>;
  archiveMapping(
    input: ArchiveMappingInput,
  ): EngineIdentityPersistenceResult<Mode, void>;
  archiveMappingByExternalId(
    input: ArchiveMappingByExternalIdInput,
  ): EngineIdentityPersistenceResult<Mode, void>;
  persistDeliveredProjection(
    input: PersistDeliveredProjectionInput,
  ): EngineIdentityPersistenceResult<Mode, void>;
  loadDesiredProjectionState(
    input: LoadMappedTargetStateInput,
  ): EngineIdentityPersistenceResult<
    Mode,
    EngineDesiredProjectionState | undefined
  >;
  persistDesiredProjection(
    input: PersistDesiredProjectionInput,
  ): EngineIdentityPersistenceResult<Mode, void>;
}

export type SyncEngineIdentityPersistenceEffects =
  EngineIdentityPersistenceEffects<'sync'>;

export type AsyncEngineIdentityPersistenceEffects =
  EngineIdentityPersistenceEffects<'async'>;

export type SyncEngineIdentityStateAdapter =
  | SyncEngineIdentityPersistenceEffects
  | { readonly effects: SyncEngineIdentityPersistenceEffects };

export type AsyncEngineIdentityStateAdapter =
  | AsyncEngineIdentityPersistenceEffects
  | { readonly effects: AsyncEngineIdentityPersistenceEffects };

export type AsyncEngineDesiredProjectionAdapter = Pick<
  AsyncEngineIdentityPersistenceEffects,
  'loadDesiredProjectionState' | 'persistDesiredProjection'
>;

type EngineIdentityPersistenceSource<
  Mode extends EngineIdentityPersistenceMode,
> =
  & (Mode extends 'sync'
    ? SyncAppPersistenceIdentityOperations
    : AsyncAppPersistenceIdentityOperations)
  & {
    persistDeliveredProjection(
      input: PersistDeliveredProjectionInput,
    ): EngineIdentityPersistenceResult<Mode, void>;
    loadDesiredProjectionState(
      entityId: string,
      internalId: string,
      targetSystem: string,
    ): EngineIdentityPersistenceResult<
      Mode,
      EngineDesiredProjectionState | undefined
    >;
    persistDesiredProjection(
      input: PersistDesiredProjectionInput,
    ): EngineIdentityPersistenceResult<Mode, void>;
  };

export function createSyncEngineIdentityPersistenceEffects(
  source: EngineIdentityPersistenceSource<'sync'>,
): SyncEngineIdentityPersistenceEffects {
  return createEngineIdentityPersistenceEffects(source);
}

export function createAsyncEngineIdentityPersistenceEffects(
  source: EngineIdentityPersistenceSource<'async'>,
): AsyncEngineIdentityPersistenceEffects {
  return createEngineIdentityPersistenceEffects(source);
}

function createEngineIdentityPersistenceEffects<
  Mode extends EngineIdentityPersistenceMode,
>(
  source: EngineIdentityPersistenceSource<Mode>,
): EngineIdentityPersistenceEffects<Mode> {
  return {
    resolveCanonicalIdentity: (input) =>
      source.resolveCanonicalIdentity(
        input.entityId,
        input.systemId,
        input.externalId,
      ),
    resolveTargetMapping: (input) =>
      source.resolveMapping(
        input.entityId,
        input.internalId,
        input.targetSystemId,
      ),
    loadMappedTargetState: (input) =>
      source.getMappedTargetState(
        input.entityId,
        input.internalId,
        input.targetSystemId,
      ),
    replaceMapping: (input) =>
      source.replaceMapping(
        input.entityId,
        input.internalId,
        input.systemId,
        input.externalId,
      ),
    archiveMapping: (input) =>
      source.archiveMapping(
        input.entityId,
        input.internalId,
        input.systemId,
      ),
    archiveMappingByExternalId: (input) =>
      source.archiveMappingByExternalId(
        input.entityId,
        input.systemId,
        input.externalId,
      ),
    persistDeliveredProjection: (input) =>
      source.persistDeliveredProjection(input),
    loadDesiredProjectionState: (input) =>
      source.loadDesiredProjectionState(
        input.entityId,
        input.internalId,
        input.targetSystemId,
      ),
    persistDesiredProjection: (input) =>
      source.persistDesiredProjection(input),
  };
}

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
  const effects = engineIdentityPersistenceEffects(adapter);
  return {
    resolveCanonicalIdentity: (input) =>
      effects.resolveCanonicalIdentity(input),
    resolveTargetMapping: (input) => effects.resolveTargetMapping(input),
    loadMappedTargetState: (input) => effects.loadMappedTargetState(input),
    replaceMapping: (input) => effects.replaceMapping(input),
    archiveMapping: (input) => effects.archiveMapping(input),
    archiveMappingByExternalId: (input) =>
      effects.archiveMappingByExternalId(input),
    recordDeliveredProjection: (input) =>
      recordDeliveredProjection(effects, input),
    updateDesiredProjection: (input) => {
      updateDesiredProjection(effects, input);
    },
  };
}

export function createAsyncEngineIdentityState(
  adapter: AsyncEngineIdentityStateAdapter,
): AsyncEngineIdentityState {
  const effects = engineIdentityPersistenceEffects(adapter);
  return {
    resolveCanonicalIdentity: (input) =>
      effects.resolveCanonicalIdentity(input),
    resolveTargetMapping: (input) => effects.resolveTargetMapping(input),
    loadMappedTargetState: (input) => effects.loadMappedTargetState(input),
    replaceMapping: (input) => effects.replaceMapping(input),
    archiveMapping: (input) => effects.archiveMapping(input),
    archiveMappingByExternalId: (input) =>
      effects.archiveMappingByExternalId(input),
    recordDeliveredProjection: (input) =>
      recordDeliveredProjectionAsync(effects, input),
    updateDesiredProjection: async (input) => {
      await updateDesiredProjectionAsync(effects, input);
    },
  };
}

function recordDeliveredProjection(
  adapter: SyncEngineIdentityPersistenceEffects,
  input: RecordDeliveredProjectionInput,
): void {
  const previous = adapter.loadDesiredProjectionState(input);
  assertDesiredProjectionExists(input, previous);
  adapter.persistDeliveredProjection({
    ...input,
    deliveredAt: new Date().toISOString(),
  });
}

async function recordDeliveredProjectionAsync(
  adapter: AsyncEngineIdentityPersistenceEffects,
  input: RecordDeliveredProjectionInput,
): Promise<void> {
  const previous = await adapter.loadDesiredProjectionState(input);
  assertDesiredProjectionExists(input, previous);
  await adapter.persistDeliveredProjection({
    ...input,
    deliveredAt: new Date().toISOString(),
  });
}

function updateDesiredProjection(
  adapter: SyncEngineIdentityPersistenceEffects,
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
  adapter: AsyncEngineIdentityPersistenceEffects,
  input: UpdateDesiredProjectionInput,
): Promise<void> {
  await updateAsyncEngineDesiredProjection(adapter, input);
}

function assertDesiredProjectionExists(
  input: LoadMappedTargetStateInput,
  state: EngineDesiredProjectionState | undefined,
): void {
  if (state === undefined) {
    throw new Error(
      `No desired projection exists for ${input.entityId}:${input.internalId} ` +
        `and ${input.targetSystemId}`,
    );
  }
}

function engineIdentityPersistenceEffects(
  adapter: SyncEngineIdentityStateAdapter,
): SyncEngineIdentityPersistenceEffects;
function engineIdentityPersistenceEffects(
  adapter: AsyncEngineIdentityStateAdapter,
): AsyncEngineIdentityPersistenceEffects;
function engineIdentityPersistenceEffects(
  adapter: SyncEngineIdentityStateAdapter | AsyncEngineIdentityStateAdapter,
): SyncEngineIdentityPersistenceEffects
  | AsyncEngineIdentityPersistenceEffects {
  return 'effects' in adapter ? adapter.effects : adapter;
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
