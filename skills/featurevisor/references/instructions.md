# Instructions

`featurevisor execute` reads and changes definitions through JSON instructions. A request runs its instructions in order over a staged copy of the project, and writes every change or none. It writes only when all of them succeed, every definition it changes ends up valid, and nothing it leaves alone breaks. An error already in a definition you change blocks the write too, so fix it in the same request. Files keep their comments, blank lines and quoting wherever a change leaves them, and a file formatted as `fmt` writes it stays formatted.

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
4. **Write.** Run the same request without `--dry-run`. Give each definition's `ifMatch`, the hash you read, so an edit made meanwhile is never overwritten.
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
| `list`              | Definitions with hashes. `type`, `keys` (such as `checkout.*`), `where` (`{ "/tags": "web" }`) and `values: true`                   |
| `read`              | One definition as authored, or a value inside it with `path`                                                                        |
| `references`        | What a definition `uses`, and what it is `usedBy`, with paths, contexts in specs and Targets included                               |
| `lint`              | Lint findings at that point of the request, as data, for the project or one definition                                              |
| `test`              | Specs run at that point of the request, all of them, those about one definition, or one spec by its own key                         |
| `evaluate`          | A feature's `enabled`, `variation` and `variables`, or a global variable's `value`, from the staged project, with the SDK's reasons |
| `create`, `replace` | A whole definition, new or existing                                                                                                 |
| `update`            | A JSON Patch                                                                                                                        |
| `delete`            | Removes a definition. Fails while anything needs it, and warns of the rest that names it                                            |
| `rename`            | Renames it and rewrites every reference, in conditions, expressions, schemas, tests and saved queries too                           |
| `copy`              | Copies it to a new key                                                                                                              |

Later instructions see earlier ones, so `lint`, `test` and `evaluate` after an `update` show the result before anything is written. Both report as data: read `valid`, or `passed` and `failures`. A failed `test` also stops the request's changes from being written, with the error `tests_failed`. Each failure has code `assertion_failed`, its spec, a `path` to the expectation, and what was `expected` and `actual` in `details`. `evaluate` warns of a deprecated feature or variable it reads, and of context values that do not fit their attributes, such as a number for a string attribute, so check its warnings before trusting the answer.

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
- `errors` and `warnings` have a `code`, a `message`, the definition, a `path` inside it and the `instruction`. Decide on `code`. Paths name list items by key where they can, such as `/rules/production/@2/conditions/@blackFriday`, so they can go straight into a patch. A problem inside a condition expression has the path of the whole expression, and the `line` and `column` of the problem in the file.
- The exit code is 1 when `ok` is false.

| Code                                              | Do                                                                                                                                                                   |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `conflict`                                        | The definition changed since you read it. Read it again, check with the user if the change matters, and retry with the new hash. Never drop `ifMatch` to get past it |
| `not_found`, `already_exists`                     | Check the key. Messages suggest a close one. Keys that differ only in capitals count as one, since macOS and Windows keep them in one file                           |
| `patch_failed`                                    | The path is wrong. The message lists the keys and items that are there                                                                                               |
| `invalid_key`, `invalid_value`, `invalid_request` | Fix the request as the message says                                                                                                                                  |
| a lint code                                       | The change would leave the project invalid. Fix it in the same request                                                                                               |
| `tests_failed`                                    | Specs fail with the change. Read `failures` in that instruction's result, then correct the change, or the specs when the behaviour is meant to change                |
| `busy`                                            | Another request has been writing for ten seconds. Retry later                                                                                                        |

Warnings to relay to the user:

- `rename_rebuckets`: users are bucketed by feature key, so a renamed feature allocates users afresh.
- `pattern_reference`: a Target selects by a pattern that matched the old key.
- `matrix_reference`: a test matrix still mentions the old key.
- `query_reference`: a saved query names the old key, and FQL would read the new one as something else there, such as a property of its rows.
- `existing_errors`: the project had lint errors this request did not cause.
- `dangling_reference`: something lint allows, such as a Target or a saved query, still names a deleted definition. Remove the name in the same request.
- `file_rewritten`: a file was written whole, so check its comments in the diff.

## Limits

Instructions change definition files only. They never write datafiles, commit or push. `featurevisor.config.js` is code and cannot be changed through them.
