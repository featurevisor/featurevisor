# Working on Featurevisor

Packages are in `packages`, example projects in `examples` and skills for AI
agents in `skills`. Use Node.js 24 or newer.

```sh
make install
make build
make format
make lint
make typecheck
make test
```

Build before running checks, and not while one runs. To test one package, run
`npm test` in its directory. `make check` adds slower checks.

- Read [the runtime contract](conformance/runtime.md) and its
  [fixtures](conformance/README.md) before changing how anything is evaluated.
- Do not change published APIs or evaluation as a side effect of other work.
- Add a test for every change in behaviour.
- Preserve unrelated edits, and keep generated files, secrets and personal
  paths out of commits.

Documentation: [featurevisor.com/docs](https://featurevisor.com/docs/).
