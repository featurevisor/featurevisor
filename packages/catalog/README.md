# @featurevisor/catalog

A website for browsing Featurevisor definitions, targeting, dependencies and test specs, and an editor for changing them on your own machine.

## Installation

```bash
npm install --save-dev @featurevisor/cli
```

## Usage

Catalog is included with the CLI. Run it from a Featurevisor project:

```bash
npx featurevisor catalog
```

It is only for reading. To change definitions on the same pages, on your own
machine, run the editor:

```bash
npx featurevisor editor
```

Where the project is in a Git repository, what was changed can be looked at and
committed there as well, on the branch that is checked out or on a new one.
Commits stay on your machine until you push them, which can be done there too,
as can pulling what others pushed and switching to another branch.

This package contains the UI assets used by the CLI. See the documentation of
the [Catalog](https://featurevisor.com/docs/catalog/), with static exports and
hosting, and of the [editor](https://featurevisor.com/docs/editor/).

## Development

`npm run dev` in this package serves the UI from its sources, with the data of
an example project or of the one that `--project=<path>` names. Add
`--editor` to change that project from it.

What edits is in `src/editorial`, and joins the pages through
`src/editable.tsx` alone. The build keeps it apart in `dist/editorial`, which
only the server of `featurevisor editor` serves, and no export has. The same
server alone answers `/instructions`, which writes files, and `/repository`,
which is Git. Without the editor, a Catalog answers nothing but reads.

## Browser checks

From the monorepo root, build Catalog and run the isolated Chrome suite:

```bash
npm run build --workspace @featurevisor/catalog
node scripts/test-catalog-browser.mjs
```

Set `FEATUREVISOR_BROWSER_BIN` or `CHROME_BIN` if Chrome or Chromium is not in a
standard location. The suite uses a temporary profile, temporary exported
fixtures and local servers on automatically selected ports. It never opens a
personal browser or changes an example project. It needs no additional packages.
Copy checks capture the Clipboard API payload inside the test page without
reading or changing the system clipboard.

Coverage includes root and nested deployment paths, browser and hash routing,
static hosting, Sets with and without environments, slash keys, test and scenario
matrix permalinks, the clipboard, filters, browser history, Git history pages
and live prefix changes without copying assets again. It also edits a project
of its own with `featurevisor editor`, and reads the files that come of it.

## License

MIT © [Fahad Heylaal](https://fahad19.com)
