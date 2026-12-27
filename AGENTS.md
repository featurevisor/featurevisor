# Working on Featurevisor

Featurevisor is a Git managed feature and configuration system. This monorepo
contains the TypeScript types, JavaScript SDK, Core, CLI, Catalog, framework
integrations, OpenFeature providers, skills and example projects.

## Setup and checks

Use Node.js 24 or newer and npm workspaces.

```sh
make install
make build
make test
make lint
make typecheck
make format
```

CI runs install, build, lint, typecheck and test on a pull request. Publishing
does not test again. `make check` adds the slower checks listed in the Makefile,
and runs before publishing. Build packages
before checks that import their output, and never rebuild one while such a
check runs.

Core's tests run under `node --no-maglev`, since V8's Maglev compiler can crash
a Jest worker on Node 24.16 (nodejs/node#64841). Run Jest in packages/core the
same way, through `npm test` or `node --no-maglev ../../node_modules/jest/bin/jest.js`.

## Where things live

- Packages live under packages, and example projects under examples. The
  default init scaffold is examples/example-yml.
- Read [the runtime contract](conformance/runtime.md) and
  [fixture guide](conformance/README.md) before changing evaluation, datafiles
  or fixtures.
- packages/expressions holds condition expressions, which Core expands into
  trees as it reads a project. A command that writes definitions must keep
  the expressions authors wrote.
- `fmt`, `migrate` and `convert` live in packages/core/src and share
  packages/core/src/rewrite with promote. After changing the house style in
  packages/core/src/formatter/style.ts, run `make build` and
  `make fmt-examples`, since every example must stay formatted.
- Catalog lives in packages/catalog. Visible changes also run
  `make test-catalog-browser`.
- `featurevisor editor` serves the Catalog's pages able to change the project,
  through instructions alone. All of it is in packages/catalog/src/editorial.
  Pages name each place with `Editable` from src/editable.tsx, which shows its
  children as they are anywhere else, and an export carries none of the editing
  code. Committing is apart from instructions, in packages/core/src/repository.
- packages/signals holds the reactive engine the React and Vue hooks and
  composables build on. They have no other way to update.
- packages/schemas holds `@featurevisor/schemas`, which validates data against
  the schemas targets deliver. The SDK carries them, as a datafile section
  its modules read with `getEntry`, and answers the conditions of their
  mutations and issues through the module API's `matchConditions`. Core
  resolves environments at build time and runs schema specs with the package,
  and Core's lint and the package must agree on every rule.
  `conformance/schemas-validation.json` holds the portable cases.
- Instructions, JSON requests that read and change definitions all or
  nothing, live in packages/core/src/instructions, with their types in
  packages/types. `featurevisor execute` runs them, and they write files
  through packages/core/src/rewrite as promote does. `execute --serve` and
  `createInstructionsHandler` answer them over HTTP. Their file watcher only
  decides when to warm up. Every request checks the files itself.
- The CLI loads only the command it runs, from the loaders in
  packages/core/src/cli/plugins.ts. Keep heavy imports, such as Zod and the
  builder, out of modules every command loads.

## Contribution boundaries

Preserve unrelated edits. Keep generated files, secrets and personal filesystem
paths out of commits. Do not change published APIs or evaluation semantics
incidentally while refactoring internals. Add regressions for behaviour changes.

Public documentation is maintained at
[featurevisor.com](https://featurevisor.com/docs/). Skills live in skills.
