# `@niceandjunky/bridgekit-engine`

Public Engine Configuration and Host Contribution contracts for Bridgekit
Client Projects.

## Supported import

Import the complete supported API from the package root:

```ts
import {
  defineEngineConfiguration,
  defineHostContribution,
} from '@niceandjunky/bridgekit-engine';
```

The package does not publish or support deep import paths.

## Public API

The package root exposes:

- Engine Configuration validation and types;
- Host Contribution and Integration Definition validation and types;
- System, Canonical Entity, System Entity Contract, and Mapping Transform
  definition helpers;
- public registries and persistence contribution contracts;
- Process Reaction, Action Delivery, Action Operation, polling, reconciliation,
  desire-generation, and synchronization contracts.

Runtime hosting implementations and Client Project composition remain owned by
the Bridgekit host package. Callback-bearing contributions use explicit host
module references when they are serialized into Engine Configuration.

## License

Apache-2.0. See `LICENSE` and `NOTICE` in the published package.
