# Instructions

`featurevisor execute` reads and changes definitions through JSON instructions. A request runs its instructions in order over a staged copy of the project, and writes every change or none. It writes only when all of them succeed, every definition it changes ends up valid, and nothing it leaves alone breaks. An error already in a definition you change blocks the write too, so fix it in the same request. Files keep their comments, blank lines and quoting wherever a change leaves them, and a file formatted as `fmt` writes it stays formatted. Instructions are in beta, so the JSON format, the Node API and the command may still change in a minor release.

Prefer it to editing YAML by hand when a change touches several definitions, needs keys renamed everywhere, or should be previewed exactly. Editing a file directly is still fine for a one line change the user can read in the diff.

## The loop

1. **Read.** Read what you will change, and keep each `hash`:

   ```bash
   npx featurevisor execute --json '{"op":"read","feature":"checkout"}'
   ```

2. **Preview.** Send the change with `--dry-run`, and end it with `{ "op": "test" }` to run the project's specs against it. Nothing is written, and `changes` holds each file's unified diff:

   ```bash
   npx featurevisor execute --json --dry-run changes.json
   ```

3. **Show the user** the diffs and any warnings, in their words, and ask before risky changes as the skill describes.
4. **Write.** Run the same request without `--dry-run`. Give each definition's `ifMatch`, the hash you read, so an edit made meanwhile is never overwritten. It compares with the definition as it was before the request, so every instruction about one takes the same hash, also under a key it is renamed to. To make sure of the whole project instead, its settings included, give the request the `ifMatch` that `describe` gave.
5. **Check** `ok` and `written`. Every write is linted first. Specs only run where a request has a `test`, and a failing one stops the write.

Always pass `--json` when reading the output. Without it, a terminal gets a report for people.

## Requests

```json
{
  "dryRun": true,
  "instructions": [
    { "op": "create", "segment": "betaTesters", "value": { "description": "Beta testers", "conditions": [{ "attribute": "beta", "operator": "equals", "value": true }] } },
    { "op": "update", "feature": "checkout", "ifMatch": "9f2c1a7b3e5d4c60", "patch": [
      { "op": "add", "path": "/rules/production/0", "value": { "key": "beta", "conditions": ["betaTesters"], "percentage": 100 } }
    ] },
    { "op": "evaluate", "feature": "checkout", "environment": "production", "context": { "userId": "user-1", "beta": true } }
  ]
}
```

An instruction names its definition by kind: `"feature"`, `"segment"`, `"attribute"`, `"variable"` (global), `"schema"`, `"target"`, `"test"`, `"scenario"` or `"query"` (saved). A list alone, or one instruction alone, is a request with only those instructions. Projects with Sets need `"set"` or `--set`, and a request changes one Set. A `value` is what the definition's file holds, as the other references here describe it. Specs are named by their file, so `tests/features/checkout.spec.yml` is `"test": "features.checkout"`.

| `op`                | Does                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `describe`          | The project's `hash`, Sets, counts and supported ops, and in `config` the settings definitions must follow, such as `environments`  |
| `list`              | Definitions with hashes. `type`, `keys` (such as `checkout.*`), `where` (`{ "/tags": "web" }`), `values` and `references`           |
| `read`              | One definition as authored, or a value inside it with `path`, and its file's text with `source: true`                               |
| `references`        | What a definition `uses`, and what it is `usedBy`, with paths, contexts in specs and Targets included                               |
| `lint`              | Lint findings at that point of the request, as data, for the project or one definition                                              |
| `test`              | Specs run at that point of the request, all of them, those about one definition, or one spec by its own key                         |
| `evaluate`          | A feature's `enabled`, `variation` and `variables`, or a global variable's `value`, from the staged project, with the SDK's reasons |
| `datafile`          | The datafile an application would load from the staged project, for an `environment` and, if given, a `target`                      |
| `create`, `replace` | A whole definition, new or existing, as a `value` or as `source`, the text of its file                                              |
| `update`            | A JSON Patch                                                                                                                        |
| `delete`            | Removes a definition. Fails while anything needs it, and warns of the rest that names it                                            |
| `rename`            | Renames it and rewrites what names it in conditions, expressions, schemas, tests and saved queries, and warns of what it leaves     |
| `copy`              | Copies it to a new key                                                                                                              |

In `list`, `values: true` includes each definition, and a list of paths only what they find, as in `"values": ["/description", "/rules/production/@everyone/percentage"]`. `references: true` includes what each `uses` and is `usedBy`, so one request finds every segment nothing uses. In `where`, a list matches when it contains the value, and `null` also matches what is missing, so `{ "/metadata/owner": null }` finds definitions without an owner. A rename leaves the key of a spec as it is, so rename the `test` too when it is named after the definition.

Later instructions see earlier ones, so `lint`, `test` and `evaluate` after an `update` show the result before anything is written. Both report as data: read `valid`, or `passed` and `failures`. A failed `test` also stops the request's changes from being written, with the error `tests_failed`, even when the spec failed before them. Each failure has code `assertion_failed`, its spec, a `path` to the expectation, and what was `expected` and `actual` in `details`. `evaluate` warns of a deprecated feature or variable it reads (`deprecated_feature`, `deprecated_variable`), and of context values that do not fit their attributes, such as a number for a string attribute (`context_value_mismatch`), so check its warnings before trusting the answer.

## Source

Prefer `update`: it says what changes, and the file keeps its comments and layout. Use `source` where the text itself matters:

- **To take a change back exactly.** Read the definition with `source: true` before the change, and `replace` it with that `source` after.
- **To repair a file that cannot be parsed.** `read` with `source: true` still gives its text and `hash`, with a `read_failed` warning and no `value`. Correct the text and `replace` it.
- **To see the file a change makes.** A `read` with `source: true` after an `update`, in a dry run, gives the whole file as it would be written, for a program that commits it some other way.

A `source` is written as it is given, never formatted, and checked like any other change. Text that cannot be parsed fails with `invalid_value`, and the `line` and `column` where the parser gives them.

## Patches

`update` takes standard JSON Patch: `add`, `remove`, `replace`, `move`, `copy` and `test`. In a list, `@` names an item by its key, a variation by its value, and a string by itself:

```json
[
  { "op": "replace", "path": "/rules/production/@everyone/percentage", "value": 50 },
  { "op": "remove", "path": "/tags/@web" },
  { "op": "move", "from": "/rules/production/@beta", "path": "/rules/production/@everyone" },
  { "op": "test", "path": "/variations/@treatment/weight", "value": 50 }
]
```

Prefer `@key` to indexes: it cannot point at the wrong rule. `add` or `move` to `@everyone` puts the item just before it, and `/-` adds to the end. Rule keys made of digits, such as `"1"`, are named `@1`, never `1`, which is an index. Only the first `@` is the marker, so a key that starts with `@`, such as `"@beta"`, is named `@@beta`.

## Responses

```json
{ "version": 1, "ok": true, "dryRun": true, "written": false, "results": [], "changes": [], "errors": [], "warnings": [] }
```

- `results` has one entry per instruction, until the first that fails.
- `changes` has each changed definition with its new `hash` and its `diff`, as Git prints it. The diffs joined together are a patch, so `git apply -R` takes a whole request back, comments included. After each `@@` is where in the definition it is, such as `/rules/production/@everyone`. Only a rename that changes nothing but capitals cannot go back that way on macOS and Windows, where Git sees one file.
- A change also has `hints` where it means something for users that its lines do not say, such as `bucket_by_changed` for everyone being bucketed again, or `rule_percentage_lowered`. They stop nothing. Relay their `message` to the user before writing.
- `errors` and `warnings` have a `code`, a `message`, the definition, a `path` inside it and the `instruction`, which is the last one that changed the definition, or that changed what it names. Decide on `code`. Paths name list items by key where they can, such as `/rules/production/@2/conditions/@blackFriday`, so they can go straight into a patch. A problem inside a condition expression has the path of the whole expression, and the `line` and `column` of the problem in the file.
- The exit code is 1 when `ok` is false.

| Code                                                             | Do                                                                                                                                                                                                    |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conflict`                                                       | The definition, or the project's configuration, changed since you read it. Read it again, check with the user if the change matters, and retry with the new hash. Never drop `ifMatch` to get past it |
| `not_found`, `already_exists`                                    | Check the key. Messages suggest a close one. Keys that differ only in capitals count as one, since macOS and Windows keep them in one file                                                            |
| `linked_file`                                                    | A definition's file is a link to another's, or both are links to one file. Change the one it leads to, or replace the link with a file first. As a warning, it names a definition that changes along  |
| `patch_failed`                                                   | The path is wrong. The message suggests a close key, or lists those that are there                                                                                                                    |
| `patch_test_failed`                                              | The patch's own `test` did not hold, so the definition is not as you expected. `details.actual` is what is there                                                                                      |
| `invalid_key`, `invalid_value`, `invalid_request`, `invalid_set` | Fix the request as the message says                                                                                                                                                                   |
| `dangling_reference`                                             | The request deletes or renames what this definition still names. Change or delete it in the same request, a spec about it included                                                                    |
| a lint code                                                      | The change would leave the project invalid. Fix it in the same request, and send it again, since some checks only run once the others pass                                                            |
| `tests_failed`                                                   | Specs fail with the change. Read `failures` in that instruction's result, then correct the change, or the specs when the behaviour is meant to change                                                 |
| `busy`                                                           | Another request has been writing for ten seconds. Retry later. Only remove the lock that the message names where nothing is running                                                                   |
| `read_failed`                                                    | The definition's file cannot be parsed or opened. Show the user the message. One that can be opened takes the whole definition again with `replace`                                                   |
| `build_failed`, `test_failed`                                    | The project was too broken to build or test before the request. Run `lint` to see why                                                                                                                 |
| `not_supported`                                                  | The project keeps its definitions somewhere other than files, so they have no `source`. Use `value`                                                                                                   |
| `write_failed`, `internal_error`                                 | Not the request's fault. Tell the user the message. If `written` is true, some files changed, so check them with Git                                                                                  |

Warnings to relay to the user:

- `rename_rebuckets`: users are bucketed by feature key, so a renamed feature allocates users afresh.
- `pattern_reference`: a Target's pattern matches the old key and not the new one, so what the Target has changes.
- `matrix_reference`: a test matrix still mentions the old key.
- `existing_errors`: the project had lint errors this request did not cause.
- `read_failed`: a definition whose file cannot be parsed or opened was passed over, so its own references are missing from the answer, and a rename or deletion may have left a name in it. The `hint` says which.
- `unknown_path`: no definition that `list` looked at has a path in `where`, and one almost like it is there. Correct the path before trusting the answer.
- `dangling_reference`: something lint allows, such as a Target, still names a deleted definition, or a saved query names a renamed one where FQL could not read the new key, or where it may mean a definition of another kind. Change it in the same request.
- `file_rewritten`: a file was written whole, so check its comments in the diff.
- `alias_written_out`: a value that a YAML anchor shares was changed in one place only, so the aliases of it are written out. Change the others too where they are to stay the same.

## From Node

`executeInstructions` takes the same requests and gives the same responses, for a script or a server:

```js
const { Datasource, executeInstructions, getProjectConfig } = require("@featurevisor/core");

const rootDirectoryPath = process.cwd();
const projectConfig = getProjectConfig(rootDirectoryPath);
const datasource = new Datasource(projectConfig, rootDirectoryPath);

const response = await executeInstructions(
  { rootDirectoryPath, projectConfig, datasource },
  { dryRun: true, instructions: [{ op: "read", feature: "checkout" }] },
);
```

It never throws: any input gets a response, so a server can pass on a request body as it is, once it has decided who may send it. Keep `datasource` between requests, and only files that changed are read again. A third argument, `{ dryRun: true, set: "production" }`, holds whatever the request says. The types, such as `InstructionsRequest`, are in `@featurevisor/types`, where `InstructionResult<"list">` is the result of one op.

A `datafile` can go straight to an SDK instance, so an application shows a change before it is written. Give it with `f.setDatafile(datafile, true)`, which replaces the one before, since a merge would keep what a change deletes. Its `revision` is a hash of what it holds, so it stays the same until the datafile changes.

## Over HTTP

For many requests in a row, or for a page or program that cannot run the CLI, start a server on this machine:

```bash
npx featurevisor execute --serve --port=4000
```

It reads and checks the project as it starts, prints `Ready after … ms`, and keeps it ready from then on, so requests skip the start of the CLI and work already done. Files edited in any other program are seen by the very next request, and so is `featurevisor.config.js`. `--dry-run` starts one that never writes, and `--set` one that works in a single Set.

`POST /instructions` takes a request and answers with its response:

```bash
curl -s http://127.0.0.1:4000/instructions -H "Content-Type: application/json" -d '{"op":"describe"}'
```

The status is 200 whenever a request was answered, so read `ok`, as everywhere else. Any other status has a body of the same shape, with the reason in `errors`: 400 for what is not JSON, 403 for a page of another site, 415 without that `Content-Type`, 421 for any host but this machine, and 500 with `invalid_project_configuration` while the configuration cannot be loaded.

`GET /instructions` streams what changes as server sent events, whether a request, an editor or Git changed it:

```js
const stream = new EventSource("/instructions");
stream.onmessage = ({ data }) => {
  const { set, hash, changes, config } = JSON.parse(data);
};
```

The first event, one for each Set, has the project's `hash` and an empty `changes`. The hash covers the settings too, so a client that lost its connection reads the project again only when the hash is another. Later events list what was created, updated or deleted, as in `{ "feature": "checkout", "change": "update", "hash": "9f2c1a7b3e5d4c60" }`, and have `config: true` when the configuration changed or can no longer be loaded, so describe the project again. A Set that is added or removed is an event too. A rename is a deletion and a creation. A change sent by the client itself comes back with the `hash` its response gave, so it can be told apart. By the time an event arrives, the project has been checked again.

Browsers let a page use it from the same address only, so serve the page and the instructions together. `npx featurevisor editor` does so, with instructions at `/instructions` beside its pages. `createInstructionsHandler` mounts them at a path of any Node server:

```js
const http = require("node:http");
const { createInstructionsHandler } = require("@featurevisor/core");

const instructions = createInstructionsHandler({ rootDirectoryPath: process.cwd() });

http
  .createServer((request, response) => {
    if (request.url === "/instructions") return instructions(request, response);
    // everything else the server has
  })
  .listen(4000, "127.0.0.1");
```

In Express, and in Vite's development server, it is `app.use("/instructions", instructions)`. It takes the same `dryRun` and `set`. `instructions.ready` settles once the project is warm, and `await instructions.close()` stops watching and ends the streams. It has no logins, so it answers only under this machine's own names, such as `localhost`, and refuses pages of other sites. Its server should listen on `127.0.0.1`.

## Limits

Instructions change definition files only. They never write datafiles, commit, push or read history. `featurevisor.config.js` is code and cannot be changed through them.
