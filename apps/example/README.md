# Bridgekit HR/Learning Client Project

This private npm workspace owns the HR/Learning Integration Definition, Client
Business, APP repositories and migrations, environment composition, and
Cornerstone Drivers used by the root Bridgekit compatibility CLI.

It is intentionally not published. Client production modules consume only the
package roots of `@niceandjunky/bridgekit-engine` and
`@niceandjunky/bridgekit-baseline`; Engine and Baseline do not depend on this
workspace.

The workspace participates in the coordinated `0.2.0` build but remains
private. The root `bridgekit` compatibility package bundles this workspace so
existing HR/Learning runtime consumers continue to work. Other Client Projects
must install and compose the public Engine and Baseline packages directly.

## Documentation

For full architectural guides, schemas, worker mechanics, and starter templates,
see the [Bridgekit Documentation](https://github.com/niceandjunky/bridgekit).
