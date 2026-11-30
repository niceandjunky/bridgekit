// SPDX-License-Identifier: Apache-2.0
export const canonicalScalarTypes = [
  'string',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'json',
] as const;

export const normalisationPolicies = [
  'none',
  'trim',
  'lowercase',
  'uppercase',
  'trim-lowercase',
  'trim-uppercase',
] as const;

export type CanonicalScalarType = (typeof canonicalScalarTypes)[number];
export type NormalisationPolicy = (typeof normalisationPolicies)[number];
export type MappingDirection = 'inbound' | 'outbound' | 'bidirectional';
export type MatchingRole = 'full' | 'partial' | 'none';
export type RelationshipCardinality = 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';
export type TransformCardinality = 'one-to-one' | 'one-to-many' | 'many-to-one' | 'many-to-many';
export type PersistencePolicy = 'persistent' | 'transient';
export type SystemRole = 'source' | 'destination' | 'bidirectional';

export interface CanonicalFieldDefinition {
  readonly name: string;
  readonly type: CanonicalScalarType;
  readonly persistence: PersistencePolicy;
  readonly columnName?: string;
  readonly matchingRole?: MatchingRole;
  readonly matchingGroup?: string;
  readonly partialMatch?: boolean;
  readonly normalisation?: NormalisationPolicy;
  readonly authoritativeSystems: readonly string[];
}

export interface CanonicalRelationshipDefinition {
  readonly name: string;
  readonly targetEntity: string;
  readonly cardinality: RelationshipCardinality;
  readonly resolution: 'identity';
  readonly persistence: PersistencePolicy;
  readonly columnName?: string;
}

export interface CanonicalEntityDefinition {
  readonly name: string;
  readonly version: string;
  readonly label: string;
  readonly labelPlural?: string;
  readonly identityStrategy: 'app-uuid';
  readonly parentEntity?: string;
  readonly tableName: string;
  readonly fields: readonly CanonicalFieldDefinition[];
  readonly relationships: readonly CanonicalRelationshipDefinition[];
}

export interface SystemDefinition {
  readonly name: string;
  readonly label: string;
  readonly role: SystemRole;
  readonly enabled: boolean;
}

interface ContractFieldBase {
  readonly name: string;
  readonly localPath: string;
  readonly direction: MappingDirection;
  readonly required: boolean;
}

export interface DirectContractField extends ContractFieldBase {
  readonly correspondence: 'direct';
  readonly canonicalPath: string;
}

export interface TransformContractField extends ContractFieldBase {
  readonly correspondence: 'transform';
  readonly canonicalPaths: readonly string[];
  readonly transform: string;
}

export interface IgnoredContractField extends ContractFieldBase {
  readonly correspondence: 'ignored';
  readonly ignoreReason: string;
}

export type SystemContractField = DirectContractField | TransformContractField | IgnoredContractField;

export interface SystemContractRelationship {
  readonly name: string;
  readonly localPath: string;
  readonly canonicalRelationship: string;
  readonly direction: MappingDirection;
  readonly required: boolean;
}

export interface SystemEntityContract {
  readonly name: string;
  readonly version: string;
  readonly system: string;
  readonly entity: string;
  readonly physicalName?: string;
  readonly fields: readonly SystemContractField[];
  readonly relationships: readonly SystemContractRelationship[];
}

interface MappingTransformBase {
  readonly name: string;
  readonly lossless: boolean;
  readonly inverseName?: string;
  readonly inverseOf?: string;
}

export interface OneToOneMappingTransform extends MappingTransformBase {
  readonly cardinality: 'one-to-one';
  readonly inputPaths: readonly [string];
  readonly outputPaths: readonly [string];
  readonly apply: (input: unknown) => unknown;
}

export interface ManyToOneMappingTransform extends MappingTransformBase {
  readonly cardinality: 'many-to-one';
  readonly inputPaths: readonly string[];
  readonly outputPaths: readonly [string];
  readonly apply: (inputs: readonly unknown[]) => unknown;
}

export interface OneToManyMappingTransform extends MappingTransformBase {
  readonly cardinality: 'one-to-many';
  readonly inputPaths: readonly [string];
  readonly outputPaths: readonly string[];
  readonly apply: (input: unknown) => readonly unknown[];
}

export interface ManyToManyMappingTransform extends MappingTransformBase {
  readonly cardinality: 'many-to-many';
  readonly inputPaths: readonly string[];
  readonly outputPaths: readonly string[];
  readonly apply: (inputs: readonly unknown[]) => readonly unknown[];
}

export type MappingTransformDefinition =
  | OneToOneMappingTransform
  | ManyToOneMappingTransform
  | OneToManyMappingTransform
  | ManyToManyMappingTransform;

export interface RegistryConfiguration {
  readonly canonicalEntities: readonly CanonicalEntityDefinition[];
  readonly systems: readonly SystemDefinition[];
  readonly contracts: readonly SystemEntityContract[];
  readonly transforms: readonly MappingTransformDefinition[];
}

export interface ContractRegistry {
  getCanonicalEntity(name: string): CanonicalEntityDefinition;
  getSystem(name: string): SystemDefinition;
  getContract(system: string, entity: string, version?: string): SystemEntityContract;
  getField(entity: string, name: string): CanonicalFieldDefinition | undefined;
  getRelationship(entity: string, name: string): CanonicalRelationshipDefinition | undefined;
  getTransform(name: string): MappingTransformDefinition;
}
