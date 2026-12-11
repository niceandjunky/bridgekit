// SPDX-License-Identifier: Apache-2.0
interface OwnedResource {
  close(): void | Promise<void>;
}

export function createOwnedResourceTracker() {
  const resources = new Set<OwnedResource>();

  return {
    own<T extends OwnedResource>(resource: T): T {
      resources.add(resource);
      return resource;
    },
    async closeAll(): Promise<void> {
      const errors: unknown[] = [];
      for (const resource of resources) {
        try {
          await resource.close();
        } catch (error) {
          errors.push(error);
        }
      }
      resources.clear();
      if (errors.length > 0) {
        throw new AggregateError(errors, 'Failed to close owned test resources');
      }
    },
  };
}
