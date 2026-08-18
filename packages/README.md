# packages/

Shared workspace packages live here. Intentionally empty for now.

Create a package only when code is genuinely shared by two or more apps —
for example an OpenAPI-generated API client consumed by `apps/web`, or shared
TypeScript config. Premature extraction adds build-graph complexity without
benefit.

A new package is picked up automatically: `pnpm-workspace.yaml` globs
`packages/*`, so adding `packages/<name>/package.json` is all that is needed.
