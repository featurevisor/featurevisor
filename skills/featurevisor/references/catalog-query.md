# Querying a project with FQL

FQL is a small read-only query language that answers questions about a project as tables. Run a query with `featurevisor query`, keep the ones a team needs in `queries/`, and open them on the Catalog's **Query** page. Both read what is defined, and what people get by evaluating with the real SDK against the datafiles `build` would write. The public docs are at https://featurevisor.com/docs/queries/. Queries are in beta, so FQL and `featurevisor query` may still change in a minor release.

When something here does not parse, check `npx featurevisor query --help`, or the cheat sheet on the page (its **?** button).

## Running a query from the CLI

```bash
npx featurevisor query "FROM features WHERE owner notExists SELECT key, description"
npx featurevisor query --file=gaps.fql
npx featurevisor query --key=rollouts.inProgress
```

- `--json` prints the rows, each with its `entity`, the attributes its `context` varies, its place `at` in the rollout and its `environment` when those make rows, and its cells in `values`, each with its `text`, `value` and `why`, which is what to parse, beside `headings`, `total`, `evaluations`, `environments`, `lenses` and `missing`, the attributes CONTEXT would need for one context's answer. `--pretty` indents it.
- `--format=markdown` prints a Markdown table, its columns lined up as Prettier would, for a pull request comment.
- `--format=csv` prints CSV, a header row then a line per row, for a spreadsheet. Lists are quoted, as `"web, mobile"`.
- `--exit-code` exits with 1 when rows come back, so a query that finds problems is a CI check. A query that does not run exits with 2, and its error names the line and column with carets under the place.
- `--max-evaluations=<n>` raises the limit of 20,000, and `--set=<set>` picks a set. Environments come from the query's ENVIRONMENT clause, never `--environment`.
- Standard input works too: `cat gaps.fql | npx featurevisor query`.

## Saved queries

A query a team asks again belongs in `queries/<key>.yml`, with `description` (required), `metadata` (optional) and `query`, the FQL as a block. Subdirectories are namespaces, so `queries/rollouts/inProgress.yml` is `rollouts.inProgress`:

```yaml
description: Features partly rolled out in production, furthest first

metadata:
  owner: platform-team

query: |
  FROM features
  WHERE share > 0 and share < 100
  ENVIRONMENT production
  SELECT key, owner, rollout(feature(key)) AS share
  ORDER BY share DESC
```

Lint parses each one against the project, so a renamed feature, variable, attribute or environment fails the queries that read it in the same pull request. `metadata` follows the project's `metadataSchema`, and `requireMetadataIn: ['queries']` requires it ([metadata.md](metadata.md)). `fmt` formats them, `npx featurevisor list --queries` lists them, and `diff` shows their changes. In a project with Sets, each set keeps its own.

Saved queries have no test specs. A query that should find nothing is a check in CI instead: `npx featurevisor query --key=<key> --exit-code` exits with 1 and prints the rows when any come back. Prefer lint for what lint already knows, such as `requireMetadataIn` with a `metadataSchema` that requires `owner`, and test specs for what users get.

## In the Catalog

Every Catalog links the page: **Query** in the sidebar, marked Beta, **Open in Query** under the lists of features, global variables, segments and attributes, with the list's search written as WHERE, and **Who gets this?** on each feature's and global variable's Overview. A project that keeps saved queries gets a **Saved** menu of them, and `/query#key=<key>` opens one by key.

## Linking to a report

The query lives in the URL after `#`, so it never reaches a server and a long one is never cut off:

```text
http://127.0.0.1:3000/query#q=FROM+features%0AWHERE+tags+includes+%27web%27
```

Encode it as form parameters, with `new URLSearchParams({ q: query }).toString()` in JavaScript or `urllib.parse.urlencode({"q": query})` in Python: spaces become `+` and new lines `%0A`. Under a Set it is `/sets/<set>/query#q=…`. With `--hash-router` the route sits in the fragment too, as `#/query#q=…`. When a question is better answered as a table, give the user such a link rather than pasting rows: they see live results, can sort and change them, and **Copy as Markdown** gives them the table for a pull request.

## Using the page

- **Writing.** The editor runs a report 400 milliseconds after typing stops, or at once with Cmd+Enter (Ctrl+Enter elsewhere). A query that does not parse yet waits longer, and not at all while completions are open. Completions open by themselves as names are typed and where the query waits for something, such as after WHERE, an operator or a comma, and Ctrl+Space opens them anywhere. They offer what fits at the caret: clauses, AND, OR and NOT, properties, reads, feature and variable keys, environments, attributes, operators for a column's type, values from the project, the values its conditions compare inside contexts and FOR EACH lists, and test scenarios after CONTEXT. Typed letters match the starts of words too, as `expFl` for `mobile.expressFlow`.
- **Errors** list under the editor as "Line 2, column 13:" with a sentence saying what to write instead, and the query underlines what each is about. Clicking an error selects that place in the editor. The last good result stays below them, dimmed and out of reach, and errors about a query the editor no longer shows fade until it runs.
- **Examples**, above the editor, holds ready questions that name the project's own team, attribute, experiment and feature. **?** opens a cheat sheet of the whole language, with examples to try. The button beside it opens a full view for wide reports.
- **Results** start with a line such as "12 rows, 36 evaluations · Audience", then the table. Keys link to their pages. Any evaluated cell opens a Why panel. A long result shows its first 500 rows, and **Show all** adds the rest. **Copy link**, **Copy as Markdown** and **Download CSV** take the whole report away.

With a browser tool, open a report's link, wait for that line, then read the table or the errors. Without one, give the user the link.

## When to use FQL, and when the CLI

| Need                                                             | Use                                                                           |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Many definitions, contexts or environments at once, as one table | FQL                                                                           |
| Counts, grouping and sorting across the project                  | FQL                                                                           |
| A report someone else can open, change and share                 | FQL link                                                                      |
| Every condition, probe and bucket behind one evaluation          | `npx featurevisor evaluate --explain`                                         |
| Scripts, CI and anything that must be parsed                     | `featurevisor query --json`, or another command's `--json` ([cli.md](cli.md)) |
| What changed between Git references                              | `npx featurevisor diff`                                                       |

FQL runs from the CLI and in the Catalog alike, with the same SDK `evaluate` uses, so a query's answer equals `evaluate --json` for the same feature, context and environment.

## The one rule

**A bare name is a property of the row, and a call reads what someone gets.**

```fql
FROM features
SELECT key, owner, feature(key), feature(key).variation
```

`key` and `owner` are properties, read from what is defined. `feature(key)` evaluates the row's own feature, and `.variation` its variation. `enabled`, `variation` and `value` are not properties: writing them gives an error that says which read to write instead.

## Clauses

Keywords are capitals. `FROM` comes first, the rest in any order, one a line by habit. A line starting with `#` is a comment. FQL's own words are capitals wherever they appear, so the environment, the context and the place in the rollout are `ENVIRONMENT`, `CONTEXT` and `AT` in `PIVOT BY ENVIRONMENT` or `ORDER BY ENVIRONMENT`, and a lowercase name is always a property or one of the project's attributes, even one called `environment`, `context` or `at`.

| Clause                                                                | Does                                                                                                                                         |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `FROM features, variables`                                            | A row per feature, global variable, segment or attribute. Several kinds make one list, told apart by `kind`. Left out, each row is a context |
| `WHERE tags includes 'web'`                                           | Keeps rows that match, written as conditions are, with `and`, `or`, `not` and brackets                                                       |
| `CONTEXT { country: 'nl', plan: 'pro' }`                              | The attributes every read is evaluated with, for a user, a device or anything else. Left out, everyone                                       |
| `AT 50`, `AT 10, 50, 90`                                              | Places them at that point of every rollout, as test specs write `at`. Several make a row each                                                |
| `FOR EACH country ['nl', 'de', OTHER]`                                | A row for each value. May repeat, and rows multiply                                                                                          |
| `FOR EACH [{ country: 'nl', city: 'amsterdam' }, OTHER]`              | A row for each context written out, each a combination, so only real combinations are evaluated                                              |
| `FOR EACH [{ city: 'amsterdam' } AS 'Amsterdam', OTHER AS Elsewhere]` | Names contexts, shown in place of their attributes in a `context` column and across the top                                                  |
| `ENVIRONMENT staging, production`                                     | Where to read, or `*` for all. Left out, the last environment configured                                                                     |
| `SELECT key, rollout(feature(key)) AS share, owner AS 'Team'`         | Columns, each with a heading `AS` gives it, one word bare or any text in single quotes. WHERE and ORDER BY name a heading of one word, bare  |
| `GROUP BY owner`                                                      | Gathers rows, and `SELECT owner, count()` counts each group                                                                                  |
| `ORDER BY owner, key DESC`                                            | Orders rows, `ASC` or `DESC`, by any property, read, detail or heading                                                                       |
| `LIMIT 10`                                                            | The first rows only, after ordering                                                                                                          |
| `PIVOT BY ENVIRONMENT`                                                | Each environment across the top, a column each under every read, a row per feature and context                                               |
| `PIVOT BY CONTEXT`                                                    | Each context CONTEXT, FOR EACH and AT make across the top, a row per feature and environment                                                 |
| `PIVOT BY country`                                                    | Each value of an attribute FOR EACH varies across the top, a row for the rest of each context, or each place with `PIVOT BY AT`              |

`SORT BY`, `FOR` without `EACH`, and `at` inside CONTEXT or FOR EACH in a project without an `at` attribute are errors that say what to write: `ORDER BY`, `CONTEXT` or `FOR EACH`, and `AT`. So are `environment`, `context` and `at` in lowercase where the project has no such attribute, such as `PIVOT BY environment`.

## Reads

| Read                                             | Gives                                                            |
| ------------------------------------------------ | ---------------------------------------------------------------- |
| `feature('checkout')`                            | On, Off, or a share such as `25%`                                |
| `feature(key)`                                   | The row's own feature, in `FROM features`                        |
| `feature('pricing').variation`                   | Its variation, or a split such as `control 50% · treatment 50%`  |
| `feature('buyButton').label`                     | One of its variables, a value per variation where they differ    |
| `feature('buyButton').settings.currency`         | A path inside an object variable, as `.name`, `[0]` or `['a.b']` |
| `variable('supportEmail')`                       | A global variable's value. `variable(key)` reads the row's own   |
| `variable('checkoutSettings').paymentMethods[0]` | A path inside it                                                 |
| `feature(key, 'staging')`                        | In an environment of its own, whatever ENVIRONMENT says          |

## Details

A detail wraps a read and gives what its evaluation says beside the answer.

| Detail                    | Gives                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `rollout(feature(key))`   | The share of the row's audience it is on for, from 0 to 100. Takes a flag read only                  |
| `rule(feature(key))`      | The key of the rule that matched, or `forced`                                                        |
| `reason(feature(key))`    | Why it evaluated as it did: `rule`, `no_match`, `conditions_unmet`, `forced`, `allocated` and others |
| `override(variable(key))` | The key of the override a value came from, for global and feature variables                          |

A detail of a variation or variable read gives that read's own evaluation. A force entry that sets only a variation leaves the flag's `reason(feature('pricing'))` at `rule`, while `reason(feature('pricing').variation)` says `forced`.

## Contexts and lenses

A context is whatever the attributes describe: a user, a device, an organization or a service, as an SDK evaluates it. Each read is answered in one of two ways, decided per feature by its own `bucketBy`:

- **One context.** When CONTEXT has what the feature buckets by, usually `userId`, or the report has AT, the answer is that context's exact On, Off, variation or value.
- **Audience.** Without it, a row describes everyone who matches it: a rule at 25% shows `25%`, and an experiment its split. A feature that requires another partly on reads the product of both shares. A variable of a feature partly on shows the value its share gets with that share, as `Next day 50%`, when the rest, who get the feature off, get another.

The line above the results names the lens: Audience, One context, Exact (global variables without rollouts), or Mixed. A Mixed report says under it which attributes CONTEXT lacks, such as `deviceId`, so add them for one context's answer everywhere. A value marked **varies** changes with where someone falls in a rollout the row's context cannot be placed in, usually a feature that a global variable or another feature requires. Its Why panel names that feature, and AT or the missing attribute in CONTEXT reads one context's value.

AT puts a context at the same place in every rollout at once, as test specs do. Real users fall independently in each feature's rollout, which the audience lens shows.

**FOR EACH** finds values itself when given none: `FOR EACH country` takes the values the read features' conditions compare with `equals`, `notEquals`, `in` and `notIn`, through segments and required features, then adds `(any other)`. Range operators such as `semverGreaterThanOrEquals` make no rows, so name such values yourself: `FOR EACH appVersion ['5.1.0', OTHER]`. `FOR EACH *` does every attribute those conditions compare, except what the features bucket by, and stops before 48 rows. `FOR EACH userId ['user-1', 'user-2']` makes a row per named user, each bucketed as an application buckets them. Values keep their type, so numbers and true or false compare as written.

**Combinations that belong together.** Several attributes in FOR EACH, as `FOR EACH country, city` or two FOR EACH clauses, cross every value with every other, so London turns up in the Netherlands. When attributes depend on each other, write the contexts out instead:

```fql
FROM features
FOR EACH [
  { country: 'nl', city: 'amsterdam' },
  { country: 'nl', city: 'rotterdam' },
  { country: 'gb', city: 'london' },
  OTHER
]
SELECT feature(key)
PIVOT BY CONTEXT
```

Each object is a context laid over CONTEXT, with a column for each key, and only these contexts are evaluated, which also keeps a report under the evaluation limit where a full cross would not be. `OTHER` is everyone the list does not name, with every key set to a value no condition mentions. A list still crosses with other FOR EACH clauses, such as `FOR EACH plan ['pro', 'free']`. `PIVOT BY CONTEXT` puts each context across the top, here a row per feature with a column for each place, and needs FROM for its rows. Columns are headed by each context's values, as `nl · amsterdam`, and OTHER as `(any other)`.

**Naming contexts.** `AS` after a context names it, which keeps columns short:

```fql
FROM features
FOR EACH [
  { userId: 'user-1', country: 'nl', city: 'amsterdam' } AS Amsterdam,
  { userId: 'user-2', country: 'gb', city: 'london' } AS London,
  OTHER AS Elsewhere
]
SELECT feature(key)
PIVOT BY CONTEXT
```

A name heads its column across the top, and in a table one `context` column holds the names in place of the list's attributes. A context without a name goes by its values. A name is one word bare or any text in single quotes, as text is quoted, each used once, and a name another context already goes by is an error too. A list without any name keeps a column per attribute. Without a list, a WHERE can keep only real pairs, as `WHERE (country = 'nl' and city in ['amsterdam', 'rotterdam']) or (country = 'gb' and city = 'london')`, though the full cross is still evaluated first.

Completions after CONTEXT offer the project's test scenarios. Choosing one writes its context, and AT with its place.

## WHERE

WHERE is a condition expression over the row's properties, the context's attributes, reads and the headings SELECT gives. Environments are chosen with ENVIRONMENT, never in WHERE. It compares with a single `=`, as SQL does, where conditions in YAML write `==`. Operators by type:

| Type          | Example                                  | Operators                                                                               |
| ------------- | ---------------------------------------- | --------------------------------------------------------------------------------------- |
| Text          | `owner = 'growth-team'`                  | `=` `!=` `in` `notIn` `contains` `startsWith` `endsWith` `matches` `exists` `notExists` |
| Lists         | `tags includes 'web'`                    | `includes` `notIncludes` `includesAny` `empty` `notEmpty`                               |
| True or false | `deprecated and not tested`              | the name alone, `not`, or `= true` `= false`                                            |
| Numbers       | `usedBy = 0`                             | `=` `!=` `>` `>=` `<` `<=`                                                              |
| Dates         | `deadline before '2027-01-01T00:00:00Z'` | `before` `after` `exists` `notExists`                                                   |

`and`, `or` and `not` may be written in capitals too. A bare word on either side of a comparison is a name, a property, an attribute or a heading, so text always takes quotes: `owner = growth` looks for a property called `growth`. A name alone means true, so it has to be true or false: `WHERE owner` is an error that says how to compare text. A heading compares its column's value, `WHERE share > 0` after `SELECT rollout(feature(key)) AS share`. WHERE names a heading as one bare word, so a heading with spaces, such as `AS 'Team name'`, is only shown: compare what its column reads instead. A heading may not take a property's or an attribute's name, so neither hides the other. A read alone, `WHERE feature(key)`, means on for everyone in the row. Under the audience lens a share is neither true nor false, so compare `rollout(feature(key))` for partial rollouts. Comparisons of properties pick rows before anything is evaluated, which keeps large projects fast and makes FOR EACH find values only in the rows kept. A list page's filter such as `tag:web` is not FQL: the error gives the condition it means, here `tags includes 'web'`.

## Columns and rows

Without SELECT, a report shows `key`, `description`, `owner` and `tags`, with `kind` first for several kinds. When it evaluates, through CONTEXT, FOR EACH, AT or a read elsewhere, it shows `key` and the row's own read instead. Whatever SELECT says, a report leads with what each row is about: `key`, each varied attribute in FOR EACH's order, or `context` for a list whose contexts AS names, and `environment` when several environments make rows, headed `ENVIRONMENT` beside an attribute called `environment`. With FROM, an attribute FOR EACH varies under a property's name, such as `owner`, keeps a column of its own with its values. Selecting the property too needs a heading, `owner AS Team`, and WHERE refuses the name, since it could mean either. A heading names a read, as `checkout enabled` or `pricing variation`, and `feature(key)` is headed `enabled`.

Without FROM, each row is a context, one for each combination CONTEXT, AT and FOR EACH give, and SELECT is needed. Bare names are the context's attributes there, `key` is an error since a context has none, and reads name their keys, as `feature('checkout')`. With nothing varied, a `context` column names the one context by its attributes, or `everyone`.

## Grouping, ordering and pivots

- **GROUP BY** gathers rows by one or more columns, and `count()` counts each group. SELECT names only what GROUP BY names, and `count()`. A list counts once per item, so totals can pass the rows. A read groups by its answer: On, Off and each share. With several environments, the environment becomes a group of its own, and `GROUP BY ENVIRONMENT` names it. Groups sort by count, most first, unless ORDER BY says otherwise, and `SELECT count()` alone counts every row WHERE keeps.
- **ORDER BY** takes properties, reads, details, `ENVIRONMENT`, `AT`, `count()` in a grouped report, or a heading `AS` gave, as one bare word. Each sorts as it reads best: a flag by its share, `deadlineStatus` by urgency, `status` by how far it reached, `kind` as feature, variable, segment, attribute, numbers and dates by size, text naturally so `item-2` comes before `item-10`, a list by its first item. Blanks come last either way. A column need not be selected, except in a grouped report. On the page, pressing a column's heading writes this clause: text from A first, dates and numbers from the largest first, and pressed again the other way.
- **PIVOT BY** says what goes across the top. `PIVOT BY ENVIRONMENT` puts each environment there, a column for each under every read. A read with an environment of its own, as `rollout(feature(key, 'production')) AS Live`, stays one column. `PIVOT BY CONTEXT` puts each context there, a column for each under every read, headed by its name or its values, and places in the rollout as `at 10`. It needs FROM for its rows. `PIVOT BY country` puts each value of an attribute FOR EACH varies there, a row for the rest of each context and each environment, and `PIVOT BY AT` each place AT names. A pivot needs a read and cannot group. It takes one thing, so `PIVOT BY ENVIRONMENT, country` is an error. For environments and countries across the top together, give each read its own environment and pivot by country: `SELECT feature(key, 'staging') AS Staging, feature(key, 'production') AS Production` with `PIVOT BY country` gives `Staging (nl)`, `Staging (de)`, `Production (nl)` and `Production (de)`.
- **LIMIT** comes after ordering, and the summary says how many there were, as "10 of 42 rows".

## Properties

| Property          | Type          | Rows                          | Holds                                                         |
| ----------------- | ------------- | ----------------------------- | ------------------------------------------------------------- |
| `key`             | text          | all                           | Its key                                                       |
| `kind`            | text          | all                           | feature, variable, segment or attribute                       |
| `description`     | text          | all                           | Its description                                               |
| `tags`            | list          | all                           | Its tags                                                      |
| `owner`           | text          | all                           | Its first owner, from metadata                                |
| `owners`          | list          | all                           | Its owners                                                    |
| `archived`        | true or false | all                           | Whether it is archived                                        |
| `deprecated`      | true or false | all                           | Whether it is deprecated                                      |
| `status`          | text          | features                      | production, enabled, other or disabled, as lists show         |
| `environments`    | list          | features, variables           | Environments it has rules or overrides in                     |
| `bucketBy`        | text          | features                      | What its rollouts bucket by, such as `userId and deviceId`    |
| `variations`      | list          | features                      | Its variations                                                |
| `variables`       | list          | features                      | Its own variables                                             |
| `type`            | text          | variables, attributes         | Its type                                                      |
| `format`          | text          | attributes                    | Its string format, such as `date-time`                        |
| `composed`        | true or false | variables                     | Whether it is composed of others                              |
| `segments`        | list          | features, variables, segments | Segments it uses directly                                     |
| `attributes`      | list          | features, variables, segments | Attributes it compares, and buckets by                        |
| `requires`        | list          | features, variables, segments | Features its conditions read                                  |
| `usedBy`          | number        | all                           | How many features and variables depend on it, directly or not |
| `usesDeprecated`  | true or false | features, variables, segments | Whether it depends on a deprecated feature                    |
| `differs`         | true or false | features                      | Whether its rules differ between environments                 |
| `promotable`      | true or false | features                      | Whether it can be promoted between environments               |
| `targets`         | list          | all                           | Targets it is in                                              |
| `tested`          | true or false | features, variables, segments | Whether tests cover it                                        |
| `testsPass`       | true or false | features, variables, segments | Whether its tests passed in the last supplied report          |
| `deadline`        | date          | all                           | When its most pressing open deadline is due                   |
| `deadlineType`    | text          | all                           | What that deadline is for, such as `remove`                   |
| `deadlineStatus`  | text          | all                           | overdue, today, upcoming, later or done                       |
| `created`         | date          | all                           | When it was introduced, from Git                              |
| `createdBy`       | text          | all                           | Who introduced it                                             |
| `updated`         | date          | all                           | When it last changed, from Git                                |
| `updatedBy`       | text          | all                           | Who last changed it                                           |
| `metadata.<path>` | text          | all                           | Anything else in its metadata, such as `metadata.jira`        |

`created` and `createdBy` are of the oldest commit that touched the definition's file, so a definition that was renamed counts as introduced under its new key. What is not committed yet has none of the four, and sorts last.

`status` counts the features a feature depends on, as the dot in lists does. A feature whose rules reach users in production while a feature it requires is off there is `other`, and one no environment lets users get is `disabled`.

In a report without FROM, a bare name is the context's attribute instead. `ENVIRONMENT` names the environment when a report evaluates.

## Values

Write values as conditions write them: text in single quotes (`'nl'`, with `\'` inside), numbers (`42`, `-5`, `2.5`), `true`, `false`, `null`, lists (`['nl', 'de']`) and objects (`{ account: { seats: 60 } }`, keys bare or quoted). FQL has no double quotes: a heading or a context's name after `AS` is text to show, so it takes single quotes too. In a FOR EACH list, `OTHER` stands for everyone the conditions do not name.

## Recipes

Each is plain FQL, so adapt the names to the project. Results depend on the project, so read them from the page rather than predicting them.

**Rollouts in progress, furthest first**

```fql
FROM features
WHERE share > 0 and share < 100
ENVIRONMENT production
SELECT key, owner, rollout(feature(key)) AS share
ORDER BY share DESC
```

**Ready to ship: fully on in staging, not yet in production**

```fql
FROM features
WHERE rollout(feature(key, 'staging')) = 100
  and rollout(feature(key, 'production')) < 100
SELECT key, owner, feature(key, 'staging') AS Staging, feature(key, 'production') AS Production
```

**Environments side by side, where rules differ**

```fql
FROM features
WHERE differs
ENVIRONMENT *
SELECT feature(key)
PIVOT BY ENVIRONMENT
```

**Who gets a feature, by every audience its rules name**

```fql
FROM features
WHERE key = 'checkout'
FOR EACH *
ENVIRONMENT *
SELECT feature(key)
PIVOT BY ENVIRONMENT
```

**Cleanup candidates: fully on everywhere, with no variations**

```fql
FROM features
WHERE variations empty and rollout(feature(key, 'production')) = 100
SELECT key, owner, updated, deadlineType, deadline
ORDER BY updated
```

**Deprecated, still on for someone**

```fql
FROM features
WHERE deprecated and rollout(feature(key)) > 0
SELECT key, owner, feature(key), usedBy
```

**Gaps: no owner, no description or no tests**

```fql
FROM features, variables
WHERE owner notExists or description notExists or not tested
SELECT kind, key, owner, description, tested
```

**Deadlines coming up, overdue first**

```fql
FROM features, variables, segments
WHERE deadlineStatus in ['overdue', 'today', 'upcoming']
SELECT kind, key, owner, deadlineType, deadline, deadlineStatus
ORDER BY deadlineStatus, deadline
```

**Ownership and tags, counted**

```fql
FROM features, variables
SELECT owner, count()
GROUP BY owner
ORDER BY count() DESC
```

A list counts once per item, so `GROUP BY tags` counts a feature under each of its tags.

**Impact before changing a segment or attribute**

```fql
FROM features, variables, segments
WHERE segments includes 'netherlands' or attributes includes 'country'
SELECT kind, key, segments, attributes, requires, usedBy
```

These are direct uses. `npx featurevisor find-usage` and the list filter `uses:netherlands` follow them at any depth.

**What one user gets, with why**

```fql
FROM features
CONTEXT { userId: 'user-1', country: 'de', plan: 'pro' }
SELECT key, feature(key), feature(key).variation, rule(feature(key)), reason(feature(key))
```

**Several users at once, a row each**

```fql
FOR EACH userId ['user-1', 'user-2', 'user-3']
CONTEXT { country: 'nl' }
SELECT userId, feature('checkout'), feature('pricing').variation, variable('supportEmail')
```

A report without FROM has a row per context and columns read from anywhere, which is how FQL joins features and variables: the context is what they share. There is no JOIN keyword.

**Several users side by side, every feature a row**

```fql
FROM features
FOR EACH [{ userId: 'user-1' }, { userId: 'user-2' }, { userId: 'user-3', country: 'de' } AS 'user-3 in Germany']
SELECT feature(key)
PIVOT BY CONTEXT
```

**Devices side by side**

```fql
FROM features
WHERE bucketBy = 'deviceId'
FOR EACH [{ deviceId: 'device-1' }, { deviceId: 'device-2' }]
SELECT feature(key)
PIVOT BY CONTEXT
```

**Each place in a rollout**

```fql
CONTEXT { country: 'de' }
AT 10, 25, 50, 90
SELECT AT, feature('checkout'), feature('pricing').variation
```

**An experiment's split in every market**

```fql
FROM features
WHERE variations notEmpty
FOR EACH country
SELECT feature(key).variation
PIVOT BY ENVIRONMENT
```

**A variable's value per variation and audience, and the override behind it**

```fql
FOR EACH country ['nl', 'de', OTHER], plan ['paid', OTHER]
SELECT country, plan, feature('buyButton').maxQuantity, override(feature('buyButton').maxQuantity)
```

**Countries across the top, plans down**

```fql
FROM features
WHERE key = 'checkout'
FOR EACH country ['nl', 'de', OTHER], plan ['paid', OTHER]
SELECT feature(key)
PIVOT BY country
```

**Global variables per market, and which override applied**

```fql
FROM variables
FOR EACH country ['nl', 'de', OTHER]
ENVIRONMENT production
SELECT key, variable(key), override(variable(key))
```

**Due this year and still live, with the ticket to close**

```fql
FROM features
WHERE deadline before '2027-01-01T00:00:00Z'
SELECT key, owner, metadata.jira AS ticket, deadlineType AS 'due for', deadline, rollout(feature(key, 'production')) AS live
ORDER BY deadline
```

A date in `WHERE` is a day, such as `'2027-01-01'`, or a time with a timezone. With `=` a day means any time on it, in UTC, and with `before` and `after` the midnight it starts at, so `after '2027-01-01'` takes in the day itself. Any other text is an error that says what to write. In `CONTEXT` and `FOR EACH`, an attribute with `format: date-time` takes only a time with a timezone.

**Why each user gets their variation, forced or allocated**

```fql
FOR EACH [{ userId: 'qa-user-1' } AS QA, { userId: 'user-1' }, { userId: 'user-7' }]
ENVIRONMENT production
SELECT feature('pricing').variation AS pricing, reason(feature('pricing')) AS flag, reason(feature('pricing').variation) AS why
```

**One user through rollouts, with a global variable that depends on one**

```fql
CONTEXT { country: 'de' }
AT 10, 30, 60, 90
ENVIRONMENT production
SELECT AT, feature('checkout') AS checkout, variable('checkoutSettings').paymentMethods AS payments
```

`checkoutSettings` reads `checkout` in its root conditions, so its override reaches only the places where `checkout` is on.

**Markets across environments, where rules differ**

```fql
FROM features
WHERE differs
FOR EACH country ['nl', 'de']
ENVIRONMENT *
SELECT feature(key)
PIVOT BY ENVIRONMENT
```

**Each team's features by how far they are on**

```fql
FROM features
ENVIRONMENT production
SELECT owner, feature(key), count()
GROUP BY owner, feature(key)
ORDER BY owner
```

**Checking a change before review**: run the same report with `feature(key, 'staging')` beside `feature(key, 'production')`, or on the branch's running Catalog beside the deployed one, and compare the two links.

## Reading results

| Cell                                | Means                                                      |
| ----------------------------------- | ---------------------------------------------------------- |
| On, Off                             | On or off for everyone in the row, or for its one context  |
| `25%`                               | On for that share of the row's audience                    |
| `control 50% · treatment 50%`       | How the audience splits, as shares of the whole row        |
| `control: Buy · treatment: Buy now` | A variable whose value differs by variation                |
| `Next day 50%`                      | A variable's value for the share a rollout turns on        |
| `… varies`                          | A value read at one place in a rollout it changes with     |
| None                                | On, with no variation                                      |
| `""`                                | Empty text, apart from no value at all                     |
| A dash                              | Nothing to show, such as a feature not in that environment |

Clicking any evaluated cell opens a **Why** panel: the lens, the reason, the matched rule or override, the share, a split, what the answer requires and what it varies with.

## Common errors

Each error points at its line and column, and most say what to write instead.

| Written                                                                                         | What to do                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `SELECT enabled`, `variation`, `value`                                                          | Read it: `feature(key)`, `feature(key).variation`, `variable(key)`                                                                              |
| `SORT BY`, `FOR` alone, `at` in CONTEXT or FOR EACH                                             | Write `ORDER BY`, `CONTEXT` or `FOR EACH`, `AT`                                                                                                 |
| `PIVOT BY environment`, `context` or `at`, or `environment` in WHERE, without such an attribute | Write FQL's own in capitals, `PIVOT BY ENVIRONMENT`, and choose environments with ENVIRONMENT                                                   |
| An attribute named as a property in FOR EACH, with that name in WHERE or selected bare          | Give the property a heading, `owner AS Team`, or write the contexts out to compare the property                                                 |
| `==` in WHERE                                                                                   | Write `=`, as SQL does                                                                                                                          |
| Text or a heading in double quotes                                                              | Write single quotes, `owner = 'growth'` or `AS 'Rollout share'`                                                                                 |
| A heading in quotes in WHERE or ORDER BY                                                        | Name it as one bare word, `ORDER BY share` after `AS share`, or compare and sort by what its column reads                                       |
| `WHERE owner`                                                                                   | A name alone means true, so compare text: `owner exists`                                                                                        |
| `owner = growth`, "No property called growth"                                                   | Quote text: `owner = 'growth'`                                                                                                                  |
| `WHERE tag:web`                                                                                 | A list's filter. Write the condition the error gives: `tags includes 'web'`                                                                     |
| `feature(key)` without FROM features                                                            | Name a key, as `feature('checkout')`, or add `FROM features`                                                                                    |
| `rollout()` of a variation or variable                                                          | `rollout()` takes a flag read, as `rollout(feature(key))`                                                                                       |
| `rule()` of a global variable                                                                   | Global variables have overrides: `override(variable(key))`                                                                                      |
| A column beside `count()`                                                                       | Add it to GROUP BY, or select `count()` alone                                                                                                   |
| `PIVOT BY country` without `FOR EACH country`                                                   | Vary it first, so its values are known                                                                                                          |
| `PIVOT BY` with GROUP BY, or with no read                                                       | A pivot shows reads across the top, and cannot group                                                                                            |
| `PIVOT BY CONTEXT` without FROM                                                                 | Add FROM for its rows                                                                                                                           |
| Two contexts called the same                                                                    | Give each a name of its own with AS                                                                                                             |
| No feature called `x`, or `x` has no variable `y`                                               | Check the key against the project. A feature's missing variable lists the ones it has, and a global variable read as a feature is named as such |
| Too many evaluations                                                                            | Narrow it with WHERE, fewer FOR EACH values, columns or environments                                                                            |

## Limits and gotchas

- A report runs up to 20,000 evaluations (rows × contexts × environments × reads). Past that it shows none and asks for a narrower one: add WHERE, fewer FOR EACH values, fewer columns or environments.
- `WHERE feature(key)` is true only when fully on. Use `rollout()` for "on for anyone".
- FOR EACH lists values found in conditions only with exact operators. Name range values yourself.
- `uses:` and `usedby:` list filters follow dependencies at any depth. FQL's `segments`, `attributes` and `requires` are direct.
- The datafiles the page evaluates come from the export, so a stale export answers for the stale project. A running `npx featurevisor catalog` re-exports on every saved change.
- When this reference and the page's cheat sheet disagree, prefer the cheat sheet's syntax, and tell the user.
