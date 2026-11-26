export const canonicalScalarTypes = [
  'string',
  'integer',
  'decimal',
  'boolean',
  'date',
  'datetime',
  'json',
] as const;

export type CanonicalScalarType = (typeof canonicalScalarTypes)[number];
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
  readonly normalisation?: string;
  readonly authoritativeSystems: readonly string[];
}

export interface CanonicalRelationshipDefinition {
  readonly name: string;
  readonly targetEntity: string;
  readonly cardinality: RelationshipCardinality;
  readonly persistence?: PersistencePolicy;
  readonly columnName?: string;
}

export interface CanonicalEntityDefinition {
  readonly name: string;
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
  readonly canonicalPath: string;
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

export interface MappingTransformDefinition {
  readonly name: string;
  readonly cardinality: TransformCardinality;
  readonly inputPaths: readonly string[];
  readonly outputPaths: readonly string[];
  readonly lossless: boolean;
  readonly inverseName?: string;
  readonly inverseOf?: string;
}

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
