// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

export const actionDependencyIndexesSchema = z.array(
  z.number().int().nonnegative(),
).readonly();

export interface ActionDependencyDefinition {
  readonly actionIndex: number;
  readonly dependencyActionIndexes?: readonly number[];
}

export function validateActionDependencies(
  actions: readonly ActionDependencyDefinition[],
): void {
  const indexes = new Set<number>();
  const dependencies = new Map<number, readonly number[]>();
  for (const action of actions) {
    if (!Number.isInteger(action.actionIndex) || action.actionIndex < 0) {
      throw new Error('Action index must be a non-negative integer');
    }
    if (indexes.has(action.actionIndex)) {
      throw new Error(`Duplicate Action index ${action.actionIndex}`);
    }
    indexes.add(action.actionIndex);
    dependencies.set(
      action.actionIndex,
      action.dependencyActionIndexes === undefined
        ? []
        : actionDependencyIndexesSchema.parse(
            action.dependencyActionIndexes,
          ),
    );
  }

  const visiting = new Set<number>();
  const visited = new Set<number>();
  const visit = (actionIndex: number): void => {
    if (visiting.has(actionIndex)) {
      throw new Error('Action dependency graph must be acyclic');
    }
    if (visited.has(actionIndex)) return;
    visiting.add(actionIndex);
    const prerequisites = dependencies.get(actionIndex);
    if (prerequisites === undefined) {
      throw new Error(`Action dependency graph is missing Action ${actionIndex}`);
    }
    for (const prerequisite of prerequisites) {
      if (!indexes.has(prerequisite)) {
        throw new Error(
          `Action ${actionIndex} depends on missing Action ${prerequisite}`,
        );
      }
      visit(prerequisite);
    }
    visiting.delete(actionIndex);
    visited.add(actionIndex);
  };
  for (const actionIndex of indexes) visit(actionIndex);
}
