// SPDX-License-Identifier: Apache-2.0
import type {
  ProcessReactionAppClient,
  AppIdentifier,
} from './app-client.js';
import type {
  EntityMaterializationIntent,
} from './entity-persistence.js';
import type { SourceVersion } from './desire-generation.js';

export interface BusinessEvent {
  readonly sourceSystem: string;
  readonly event: string;
}

export interface ProcessReactionTrigger {
  readonly transactionId: string;
  readonly system: string;
  readonly event: string;
  readonly payload: unknown;
}

export interface ProcessReactionContext {
  readonly transactionId: string;
  readonly system: string;
  readonly event: string;
  readonly actionIndex: number;
  readonly targetSystem: string;
  readonly appClient: ProcessReactionAppClient;
}

export interface MappingIntent {
  entityId: string;
  internalId: string;
  targetSystem: string;
  externalId?: string;
  sourceSystem?: string;
  sourceExternalId?: string;
  deliveredProjection?: Readonly<Record<string, unknown>>;
  relationshipIntents?: readonly {
    readonly field: string;
    readonly entityId: string;
    readonly internalId: string;
  }[];
}

export type DeferredMappingIntent = Omit<MappingIntent, 'internalId'>;

interface ProcessReactionOutputBase {
  readonly operation: string;
  readonly payload: unknown;
  readonly targetId?: string;
  readonly dependencyActionIndexes?: readonly number[];
  readonly desireIntent?: {
    readonly entityId: AppIdentifier;
    readonly internalId?: AppIdentifier;
    readonly sourceSystem: string;
    readonly sourceExternalId: string;
    readonly sourceVersion?: SourceVersion;
  };
  readonly projectionIntent?: {
    readonly entity: string;
    readonly internalId: AppIdentifier;
    readonly projection: Readonly<Record<string, unknown>>;
  };
  readonly mappingRekeyIntents?: readonly {
    readonly entityId: AppIdentifier;
    readonly internalId: AppIdentifier;
    readonly system: string;
    readonly externalId: AppIdentifier;
  }[];
}

export type ProcessReactionOutput = ProcessReactionOutputBase & (
  | {
    readonly mappingIntent?: MappingIntent;
    readonly materializationIntent?: never;
  }
  | {
    readonly mappingIntent: DeferredMappingIntent;
    readonly materializationIntent: EntityMaterializationIntent & {
      readonly sourceSystem: string;
      readonly sourceExternalId: string;
    };
  }
);

export interface ProcessReaction<Prepared = unknown> {
  readonly name: string;
  readonly targetSystem: string;
  prepare(
    trigger: ProcessReactionTrigger,
    context: ProcessReactionContext,
  ): Promise<Prepared> | Prepared;
  transform(
    trigger: ProcessReactionTrigger,
    prepared: Prepared,
    context: ProcessReactionContext,
  ): unknown;
}

export interface MatchedProcessReaction {
  readonly reaction: ProcessReaction;
  readonly actionIndex: number;
}

export class ProcessReactionRegistry {
  private readonly reactions = new Map<string, ProcessReaction[]>();

  public register(
    event: BusinessEvent,
    reaction: ProcessReaction,
  ): this {
    const key = reactionKey(event);
    const registered = this.reactions.get(key) ?? [];
    if (registered.some((candidate) => candidate.name === reaction.name)) {
      throw new Error(
        `Duplicate Process Reaction ${reaction.name} for ${event.sourceSystem}/${event.event}`,
      );
    }

    this.reactions.set(key, [...registered, reaction]);
    return this;
  }

  public find(event: BusinessEvent): MatchedProcessReaction[] {
    const reactions = [...(this.reactions.get(reactionKey(event)) ?? [])];
    reactions.sort((left, right) =>
      compareCodePoints(left.targetSystem, right.targetSystem)
      || compareCodePoints(left.name, right.name),
    );
    return reactions.map((reaction, actionIndex) => ({
      reaction,
      actionIndex,
    }));
  }
}

export interface ProcessReactionContribution {
  readonly name: string;
  readonly sourceSystem: string;
  readonly event: string;
  readonly targetSystem?: string;
  readonly process: Pick<ProcessReaction, 'prepare' | 'transform'>;
}

export function registerProcessReactionContributions(
  registry: ProcessReactionRegistry,
  contributions: readonly ProcessReactionContribution[],
): void {
  for (const contribution of contributions) {
    if (contribution.targetSystem === undefined) {
      throw new Error(
        `Process Reaction ${contribution.name} requires a target System`,
      );
    }
    registry.register({
      sourceSystem: contribution.sourceSystem,
      event: contribution.event,
    }, {
      name: contribution.name,
      targetSystem: contribution.targetSystem,
      prepare: (trigger, context) =>
        contribution.process.prepare(trigger, context),
      transform: (trigger, prepared, context) =>
        contribution.process.transform(trigger, prepared, context),
    });
  }
}

function reactionKey(event: BusinessEvent): string {
  return `${event.sourceSystem}\0${event.event}`;
}

function compareCodePoints(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}
