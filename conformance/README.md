# SDK conformance

These fixtures define portable behaviour shared by Featurevisor SDKs. The JavaScript SDK is the reference implementation, but expected results are specified explicitly rather than accepted from whichever SDK runs a test.

External SDK maintainers should start with the normative
[`runtime.md`](runtime.md) contract. Native CLI runner maintainers should also
read the separate [`test-execution.md`](test-execution.md) input protocol. SDK
runtime fixture versions, datafile schema versions and native test execution
schema versions are independent.

## Main contract

`sdk-v3.json` retains its historical filename. Its `version` identifies the actual contract, which now includes v4 conditions. Consumers must check the version and execute its sections, not just copy the file or update a version assertion.

Version 12 adds `requiredFeatures.evaluationCases`, with nine explicit detailed evaluation expectations using `requiredFeatures.datafile`. Each case has a `type` (`flag`, `variation` or `variable`), an optional `feature` key, an optional `variable` key, and an `expected` object. A variable case without `feature` evaluates a global variable. Create an independent instance for each case, evaluate twice and compare every supplied expected field. Reject unsupported versions before evaluating any cases. The current expectations use `conditions_unmet` for root gates and retain variation and feature variable disabled value policies.

Version 13 adds 62 `includesAny` and `notIncludesAny` condition cases, bringing
`conditionCases` to 152. Execute them all, including malformed operands, empty
arrays, nested paths and strict primitive matching. `test-checks.json` version 3
contains 255 cases, including 36 array list membership checks with literal and
resolved operands, feature variables, comparison errors and short circuiting.
The native execution protocol and datafile schema versions are unchanged.

Version 14 adds 23 numeric comparison cases, bringing `conditionCases` to 175
and array list membership cases to 73. Preserve the literal `1.0` spellings
in this JSON file so native parsers exercise integer and floating values in
both operand positions. Large `1e30` and tiny `1e-100` numbers must compare
without decimal overflow or rounding to zero. JSON cannot encode NaN or
infinity, so native unit tests cover those host values separately. Do not
reserialize this fixture through JavaScript when syncing native copies.

Version 15 adds 14 further integer and floating comparison cases, bringing
`conditionCases` to 189. Both operand directions are covered for `notEquals`,
`in`, `notIn` and the four numeric comparisons. The existing `equals` cases
remain, and the array list membership count stays 73. Preserve all raw `1.0`
spellings when syncing this version too. These are runtime tests. Authored
condition `in` and `notIn` still require string attributes and string candidates.

Version 16 adds `bucketedNumbers`, 18 keys with the MurmurHash3 x86 32-bit
`hash` of their UTF-8 bytes under seed 1 and the `bucketedNumber` the SDK
derives from it. The keys cover every length remainder, an empty key, a NUL,
accents, CJK and an emoji. Run them on every platform the SDK compiles for:
Dart's web build multiplied 32-bit values as doubles and bucketed every
rollout differently, which only rollouts below 100 percent show.

Version 17 lets `before` and `after` read a date alone, `YYYY-MM-DD`, as
midnight UTC on either side. It changes the answer of one case, which expected
no match, and adds seven, bringing `conditionCases` to 196.

## Unified conditions and the native release gate

The v4 CLI emits `schemaVersion: "4"`. The v4 SDK also reads v3 datafiles.
The JavaScript canonical fixtures migrate only unreleased requiredVariables
selectors and root evaluation expectations. Legacy segments and requiredFeatures
datafiles retain their original content and historical numeric spellings.
Section names in sdk-v3.json remain stable for existing fixture adapters.

`sdk-conditions.json` version 1 has capability `unified-conditions`. Each case
contains its own datafile, name, context, type (`flag` or `variable`), feature or
variable key, expected fields, and optional instance options and dependencies.
Create an independent instance per case and evaluate twice. For variable cases,
`expected.value` is the ordinary getter result. Other expected properties belong
to the detailed evaluation. For flag cases, compare the detailed enabled state
and use the ordinary boolean getter too. An error evaluation may omit enabled
while the getter returns false. Do not require unrelated metadata to be absent.

When dependencies are supplied, capture beforeEvaluation callbacks with a
dependencyPurpose during one detailed evaluation. Compare their ordered feature,
variable and dependencyPurpose fields exactly. Exclude the root callback and
reset observations between calls. This verifies short circuiting, memoization,
the condition tag and composition gates running before their sources.

The fixtures cover every leaf kind, wildcard and mixed groups, recursive
segments, segment cycles, gate reasons, force and sticky bypasses, rule fall
through, inherited overrides, composition fallbacks and legacy normalization.
`matches` cases pin `^`, `$`, `\s` and `.` as `runtime.md` describes them, with
trailing line breaks, values over several lines, U+00A0, U+FEFF, U+0085 and
U+2028, and two cases compare integers above 2^53 as doubles.
Explicit null root gates are distinct from omitted gates in both schema 2 and
schema 4 inputs. They report conditions_unmet with conditions set to null and
use a variable's disabledValue. A NOT array containing a null child still
negates that child's ordinary false result. Do not confuse that case with a
malformed nonarray NOT operand.

Execute every case in each capability fixture twice. Assert that the number of
executed cases matches the fixture contents rather than a fixed historical
count. Portable metadata comparisons require field presence for `conditions`,
including expected nulls. Other fields compare values without requiring typed
nullable models to distinguish omission from null. Preserve JSON object and
list distinctions and primitive types, while comparing equivalent integer and
floating numbers numerically.

## Selector diagnostic sequence

`sdk-diagnostics.json` version 1 is a separate stateful diagnostic contract.
Start each case with an empty instance and an error level diagnostic handler.
Execute its operations in order, comparing each result and the diagnostic list
emitted during that operation. Compare diagnostics as an unordered list because
entity traversal order differs across platforms. Preserve duplicate counts.
Compare `code`, `level`, exact `details` and the current `revision` read from
the instance inside the handler.

For feature parse diagnostics, reenter the ordinary flag getter from the
handler once. The accepted entity must already be available, with no repeated
parse diagnostic. Run the complete sequence twice with independent instances.
The fixture checks eager legacy loading, lazy current reads, repeated reads,
unrelated partial updates and fresh diagnostics after entity replacement.

`native-baseline/` preserves the earlier contract as the generator's historical
input. Do not regenerate it. The native copy guard now compares SDK and provider
copies with the current fixtures in this directory, including both capability
fixtures. Preserve the original bytes, especially numeric spellings. Matching
copies alone do not establish conformance. Each adapter must execute the cases,
and each native runner must pass the current Example 1 and composition project.

Regenerate with `node scripts/generate-sdk-v4-conformance.mjs --write`, after
building the SDK. Use `--check` to execute all generated runtime cases and check
freshness. The generator preserves historical JSON lexemes when migrating the
frozen source fixtures, and appends the handwritten condition cases in
`scripts/fixtures/sdk-conditions-patterns.json` as written, since some hold
integers above 2^53. Neither command writes native repositories.

## Composition capability

`sdk-composition.json` version 2 is a separate capability fixture with 26 named
cases. It covers all getter reference forms, decoded JSON, disabled and sticky
sources, nested composition, runtime overrides, nested continuation, required
features and variables, null members, literal replacement and failure cleanup.
Compare every expected value and evaluation field, keep source data unchanged
and verify fresh outer objects for successful nonsticky map compositions.
String compositions return the source value directly, including null, scalars,
arrays and decoded JSON. Their aliases can chain and apply runtime overrides.
JSON sources must be decoded exactly once. Mutations must not modify sources.

The native copy guard requires this fixture. Passing the older fixtures does
not establish composition support. Each adapter must execute every case and
cover ownership and callback behaviour in language specific tests.

## Shared experiment allocation

Example 1 defines `experimentAllocation`, whose bar, qux and
holdout variations gate dependent features through feature leaves in
`conditions`. Feature and scenario specs cover allocation boundaries and the holdout.
After the Node packages are built, verify ordinary hashing without fixed bucket
overrides from the monorepo root:

```sh
node scripts/test-experiment-allocation.mjs
```

This read only check evaluates 20,000 user IDs in each configured environment,
checks every assignment against both dependent flags and requires each cohort
to remain within three percentage points of its configured 40/40/20 share.
The CLI integration suite runs the same check.

## Version comparisons

`semver.json` contains 44 explicit order expectations, including invalid strings.
Run each pair in both directions through all six version operators. Exercise
attribute and variable conditions, and CLI checks using
literal and evaluated operands. Invalid strings must not become successful
conditions or checks through negation. The runtime contract defines ordering
without depending on a host language's integer size, Unicode digit parsing or
regular expression line anchors.

Native unit suites consume their local copy. The runner conformance script also
generates an isolated authored project with 528 comparisons from this corpus.
It verifies native evaluation and structured comparison failures after building
datafiles through the Node CLI. Example 1 keeps smaller readable demonstrations
in `versionGate`, `versionMessage`, `stableVersion` and their tests.

## Supplemental v4 cases

`sdk-v4-cases.json` version 1 contains 255 cases for accumulating overrides, all eight mutation operations, selectors, typed paths, primitive equality, malformed programs, null versus missing values, required variable errors, and shallow emptiness operators. Forty paired cases compare complete values with ordinary first match runtime programs, covering nested fallbacks, literal resets, prerequisites, and parsed or stringified selectors.

Each case contains:

- `name`: the test identifier.
- `datafile`: the complete input datafile.
- `context`: the evaluation context.
- `options`: instance options, using canonical SDK names.
- `expected.value`: the ordinary global variable getter result for `subject`.
- Other `expected` properties: the corresponding fields on its detailed evaluation.

Create an independent instance for each case. Evaluate it twice through both the ordinary getter and detailed evaluator. Compare the expected fields without requiring unrelated evaluation metadata to be absent. The SDK must not modify input defaults or mutation operands. Tests should also ensure mutation state does not carry over to the second evaluation.

Malformed input cases require failure, never a successful default or partial accumulated result. The reference SDK reports evaluation errors. A strongly typed SDK may reject a malformed datafile while decoding it; document that distinction and still test that it cannot evaluate successfully. Do not skip these cases because the language represents valid operations with an enum.

The portable fixture does not replace native tests for module callbacks, concurrency, child state, diagnostics, subscription cleanup, dependency notifications, or API removal. Those behaviours require assertions beyond JSON inputs and outputs.

## OpenFeature provider cases

`openfeature-provider.json` is a small, versioned provider contract. Every
provider suite checks `kind` and `schemaVersion`, loads the shared datafile,
and exercises resolution cases with its native OpenFeature client where feasible.
The sixteen resolution cases include map and alias compositions, JSON decoded
exactly once, copied override mutations, disabled gates and dependency errors.
Keep these reason mappings aligned: `variable_composed` is `TARGETING_MATCH`
and `conditions_unmet` is `DISABLED`.
`targetingCases` checks whether an absent targeting key preserves an existing
field and an explicitly empty key overrides it. Provider suites also check
custom targeting field configuration and input ownership. Lifecycle, events,
concurrency and callback ordering remain native tests. The Go, Swift,
Python and PHP OpenFeature clients cannot pass the distinction
between an omitted and explicitly empty targeting key through their normal
targeting key API. Their provider suites document and test the available field
attribute workaround.

Rust's upstream structured value API cannot represent JSON null. Its provider
suite checks the nonnull cases and records the two null cases as the accepted
upstream limitation.

The fixture is copied into the Go, Rust and Elixir provider modules, both Dart
provider packages, and the Java, Swift and .NET provider test resources. These
copies are checked by the guard so standalone provider tests do not rely on a
sibling repository path.
The Dart client also embeds the exact JSON in a generated Dart test constant so
the same corpus runs on the VM and in Chrome. The guard checks that embedded
copy against the canonical provider fixture too.

## Stateful runtime cases

`sdk-stateful.json` uses `kind: "featurevisor.sdk-stateful"` and
`schemaVersion: 1`. It covers ordered datafile updates, dependency propagation,
rejected input preserving previous state, and root versus child sticky ownership.
Consumers must reject an unsupported kind or version before applying an
operation. Run each case with a fresh root instance, apply operations in order
and compare the events and results after every operation.

The stateful fixture complements the stateless files. It does not replace native
tests for callback ordering, lock discipline, race safety, cleanup or package
ownership.

With the native SDK repositories checked out alongside this monorepo, verify
that every copied fixture matches its frozen native baseline:

```sh
make check-conformance-fixtures
```

This optional local check reports missing or changed copies, including Dart's
package copies, where the schemas fixtures sit beside `featurevisor_schemas`.
It never rewrites files and is not part of `make check` or CI.
Keep the baseline untouched during this JavaScript migration. After the native
ports are authorised, review fixture changes deliberately, update every adapter,
then change the guard to the current contract and rerun native tests.

## Datafile sections

`sdk-sections.json` uses `kind: "featurevisor.sdk-sections"` and
`schemaVersion: 1`. A datafile can carry top level keys besides the SDK's own,
such as `schemas` for `@featurevisor/schemas`. Reject an unsupported kind or
version before running any case.

`evaluationCases` are for every SDK. Create an instance from each case's
datafile, which may be a JSON string, and context, then evaluate every result
twice. Sections change no answer, and a decoder never rejects an unknown top
level key, whatever its value, including a string or a list.

`carriageCases` are for SDKs with the module API of the SDK extension points,
which every SDK has. Apply the operations in order. After the
initial datafile and after each operation, compare `sections` in the
`datafile_set` details, the entry keys and the entries. Compare lists as
unordered. An entry expected as `null` is absent. A section the instance holds
or the new datafile has is listed, empty when nothing in it changed.

The native copy guard requires this file in every native SDK.

## Event details

`sdk-events.json` uses `kind: "featurevisor.sdk-events"` and
`schemaVersion: 1`. It pins the details of `context_set` and `datafile_set`,
which the stateful fixture compares only in part. Reject an unsupported kind or
version before running any case.

`contextCases`: create an instance with the case's `context` and no datafile,
and spawn a child from it with `childContext`, or an empty context. Subscribe
to `context_set` on both. For each operation, call `setContext` on its
`target`, `root` or `child`, with its `context` and `replace`, and compare the
one event it emits with `expect`: the stored `context` afterwards, `replaced`
and `keys`. `keys` lists the top level keys whose values changed, compared by
value: objects key by key in any order, arrays item by item, and numbers by
their numeric value, so `30` and `30.0` are the same. Null is a value, so a key
set to null where it was absent, or removed where it held null, has changed. A
merge can change only the keys it carries, and a replace any key of either
context. A child's own context starts as the parent's with `childContext`
over it, and its keys compare against that.

`datafileCases`: create an instance with the case's `initial.datafile`, or none,
and subscribe to `datafile_set`. For each operation, call `setDatafile` with its
`datafile` and `replace`, and compare the one event it emits with `expect`,
field by field. `segments` lists the segments whose definitions were added,
changed or, on a replace, removed. A segment that reads a changed one, as
`benelux` reads `netherlands`, is listed only when its own definition changed,
while the features and global variables that read either are in `features` and
`variables`. The first datafile lists every feature, global variable and
segment. An instance without a datafile has the revision `unknown`.

Compare `keys`, `features`, `variables`, `segments` and each section's list as
unordered. The native copy guard requires this file in every native SDK.

## Extension conditions

`sdk-extension-conditions.json` uses `kind: "featurevisor.sdk-extension-conditions"`
and `schemaVersion: 3`, for SDKs with the module API's `read`, the method
named `evaluate` until the evaluation contract. For each case,
create an instance from the fixture's `datafile` and `context`. When the case
gives `module`, first add a module whose `beforeEvaluation` merges its
`context` over the options' context, for every evaluation. Register a module to
reach the API, and read `{ type: "schema", key: "subject" }` with the case's
`context`, calling the scope's `matchConditions` with the case's `conditions`,
twice. When a case gives `input`, pass a reader for `input` leaves that returns
the value under the path as a key, and reads a missing key as absent, which
differs from null. Without `input`, pass no readers. Compare the answer with
`expected`. Collect diagnostics at `warn`: any other than
`condition_unsupported` fails the case, and the `entityType` and `entityKey`
of the `condition_unsupported` ones, in order, must equal `reports`, none when
it is absent. Run the cases given as objects as JSON text too, where the SDK
takes both, each form with a fresh instance. Cases with `calls` run as objects
only, since a patch changes an object.

Version 2 adds `reports` and `calls`. A case with `calls` makes them in turn,
once each, on one instance and one conditions object of the runner's own,
decoded from `conditions`, in place of the two rounds. Before a call, set each
`patch` entry's `value` at its `path` in that object, in place, the way an
extension holding its conditions changes them. Read the entry `key`,
`subject` when absent, and pass readers named by `readers`, in that order,
each reading `input`. Without `readers`, pass `input` when the case gives
`input`, and nothing otherwise. An empty list passes no readers. Compare the
answer with the call's `expected`, and what the call alone reports with its
`reports`. `runtime.md` describes what the cases pin, under "Extension
conditions".

Version 3 adds `reads`, for the scope's `read`, and the global variables they
name. For each, create an instance as for a case, with its `module` and the
read's `context`, and read `source` once. Compare the value with `expected`, or
check it has none, `undefined` in JavaScript, when the read is `missing`, which
differs from an `expected` of null. Every diagnostic at `warn` or above must be
in its `diagnostics`, none when it is absent. Read it again and compare the two.

## Observations

`sdk-observations.json` uses `kind: "featurevisor.sdk-observations"` and
`schemaVersion: 1`, for SDKs with the evaluation contract: the module hook
`observeEvaluation` and the module API's `evaluate` and `read`. Reject an unsupported
kind or version before running any case. `runtime.md` describes what the cases
pin, under "The evaluation contract".

For each case, create an instance from the fixture's `datafile` and `context`,
collecting the codes of diagnostics at level `error`. Add the case's `modules`
in order, each behaving as described:

- `beforeEvaluation.context` merges its values over the options' context, for
  every evaluation.
- `beforeEvaluation.throwFor` throws for an evaluation of its `type` whose
  feature key, extension entry key or global variable key is its `key`.
- `beforeEvaluation.featureKey` maps a feature key to the one to evaluate
  instead, for every evaluation whose feature key it names.
- `afterEvaluation` returns, for an evaluation of its `type`, a copy with the
  fields in `set`, and every other evaluation as it is.
- `afterEvaluation.throwFor` throws for an evaluation of its `type` whose `key`
  is its `key`.
- `bucketKey.throws` makes the module's bucket key hook throw, for every
  evaluation that buckets.
- `observeEvaluation.throws` throws on every observation.

Refuse a case whose modules name a phase or a part the runner does not know,
before adding any module, so a fixture that grows fails clearly.

Then add a recording module, whose `afterEvaluation` records the `type` and
`key` of what it gets and returns it unchanged, and whose `observeEvaluation`
records each observation: `type`, `key`, `source`, `reason`, `value` and, when
the case lists `observeContext`, `context` with those keys of the options'
`context`.
`value` is `enabled` for a flag, the variation's value for a variation,
`variableValue` for a variable and `details` for an extension's evaluation, and is
left out when absent. Where an SDK always gives an extension's details as a
dictionary, an empty one counts as absent. Last, add a module to reach the module API.

Make the case's `calls` in order:

- `isEnabled`, `getVariation`, `getVariable`, `getFeatureEvaluations` and
  `getVariableEvaluations` with `args`, on a child spawned with `child` when the
  call gives one, comparing the result with `value` when the call gives one.
  A call with `options` passes them as the getter's options, after its keys and
  its context, an empty context when `args` give none.
- `setDatafile` sets the fixture's datafile again, replacing, with `revision`.
- `evaluate` with the `entry`'s `type` and `key`, and a callback that
  matches `conditions` and answers `{ reason: "answered", details }`, where
  `details` has `matched`, the answer, and `region`, the scope's context's
  `region`, left out when absent. With `catch`, the callback matches
  `conditions` catching a failure, then always matches `then`, failed or not,
  catching again, and `matched` is the answer of `conditions`. Compare the
  evaluation's `type`, `key` and `reason`, and its `details` unless the reason
  is `error`, with `value`.
- `read` with the `entry`'s `type` and `key`, and a callback answering
  `matchConditions` of `conditions`, compared with `value`.

Compare the observations with `observations`, in order, the recorded
`afterEvaluation` calls with `afterEvaluation` when the case gives it, and the
diagnostic codes with `diagnostics`, none when it is absent.

## Extensions

`sdk-extensions.json` uses `kind: "featurevisor.sdk-extensions"` and
`schemaVersion: 1`, for SDKs with `getExtension`. For each case, create an
instance from the fixture's `datafile` and `context`, collecting the codes of
diagnostics at level `warn` and above, and add a module to reach the module API.
Then run the case's `steps` in order. `on` names what a step is about: `root`,
the instance, or the child a `spawn` step made under that name.

- `spawn` makes a child under the name in `as`, with `context`,
  `stickyFeatures` and `stickyVariables` when the step gives them.
- `match` compares the answer of `conditions` with `expected`, for the child
  when `on` names one, in `read`, in `evaluate` and with the module API's own
  `matchConditions`, each with the step's `context`.
- `read` compares what the scope's `read` gives for `source` with `expected`.
- `setContext`, `setStickyFeatures` and `setStickyVariables` give `value` to
  the instance or the child.
- `register` gives the instance or the child an extension of the runner's own,
  under one name of the runner's for every step, and calls it `as`. With
  `replace` it takes the name. With `forChild` it makes one for a child when
  asked, whose `close` the runner records.
- `release` gives back the name of the one called `as`.
- `get` asks for the extension by its name. `found` is null for none, the `as`
  of one registered, or `{ madeFrom, time }` for one `madeFrom` made for a
  child, the `time`th it made, with no more made than that.
- `whenTold` runs its own `steps` while the next `duplicate_extension` is being
  reported, from the diagnostic handler itself. A case whose steps never ran
  fails.
- `close` closes a child, and the ones made for it that close with it are those
  `closes` lists.

Compare the collected codes with `diagnostics` at the end, each a new instance's
own.

## Conditions today

`conditions-today.json` version 2 pins how every operator answers a comparison
with a literal `value`, with the attribute present and matching, present and
not matching, of another type, missing and null, plus a few values an operator
reads specially, such as empty lists and plain dates. Run each case with the
SDK's condition matcher, as `sdk-v3.json` runs `conditionCases`, and compare
the answer with `expected`. These answers never change: a comparison with a
literal keeps them whatever is added beside it, and version 2 changed only a
date alone, which `before` and `after` now read. A literal `notEquals` matches a
missing attribute, while `notIn`, `notIncludes`, `notContains`,
`notIncludesAny` and `notMatches` do not. Pass this fixture before changing
anything else in a condition engine. `scripts/generate-conditions-conformance.mjs`
writes it, and `--check` verifies it.

## Conditions with valueFrom

`conditions-value-from.json` version 3 holds instance cases. Create an
instance from each case's `datafile`, evaluate the flag or global variable
named `subject` with the case's `context` twice, and compare the fields of
`expected`. Collect `condition_unsupported` diagnostics and compare their
`code`, `level` and the `details` each expected diagnostic lists. Their
message and `construct` are free text. The `unsupported` group pins
conditions an SDK does not know failing closed, as `runtime.md` describes
under "Conditions an SDK does not know". Collect at `warn`: any other warn or
error diagnostic fails the case, except an error where `expected.reason` is
`error`.

Version 2 adds `updates`, in the `update` group. After its first two
evaluations, a case applies each update's `datafile` in turn with
`setDatafile`, merging it, or replacing when `replace` is true, then evaluates
`subject` twice again and compares that update's `expected`, and the
`condition_unsupported` diagnostics reported since it began, its loading
included, with its `diagnostics`. They pin that an update reports again only
for the entities it replaced, on first read for schema "4" and on loading for
schema "2", that a segment's cached "reads attributes alone" follows an update
that makes it read a variable, and that what `valueFrom` reads follows an
update to its variable or feature. The same generator writes it.

Version 3 adds the `malformed` group: comparisons lint refuses and Core never
writes, such as one with no `operator`, a group whose value is not a list, or a
negative number in a variable's path. Each does not match and never fails the
evaluation, so the flag's next rule is tried, and `not` around it matches, as
`runtime.md` says under "Malformed comparisons". A case may list `tolerated`
codes: a warn diagnostic with one of them may appear any number of times, or
not at all, since whether to warn is each SDK's choice.

## Schemas validation

`schemas-validation.json` uses `kind: "featurevisor.schemas-validation"` and
`schemaVersion: 3`. Each case has a datafile's `schemas` section, the key to
validate, a value, and the expected issues, each with its `code`, `path` and
`params`. An empty list means the value passes. Validate every case twice and
compare issues as an unordered list. Messages are not part of the contract.

Version 2 adds rules that change under conditions. A case can give the
`segments` its schemas' conditions read and the `context` validation uses.
Schemas can carry `mutations`, each `{ key, conditions, operations }`, and
`issues`, each `{ key, conditions, path, message }`, with conditions written
as trees, `input` leaves reading the value at the node they sit on, and
`valueFrom` reading the other side of a comparison, as "Extension conditions" in
`runtime.md` describes. An expected issue can name the `mutation` that set or
changed its rule, and an issue entry reports `code: "refine"` with its key in
`params.refine`. Compare `mutation` when an expected issue gives it.
Preserve the raw `2.0` and `1.0` spellings, which check that numbers compare
by value, and the emoji, whose lengths count code points.

Version 3 adds `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`,
`dependentRequired` and the format `date`, as `runtime.md` describes them, an
entry's `params`, and keywords that read their value. A case can give the global
`variables` its schemas read, as a datafile carries them.

Version 3 also adds how a value is read, `excluded`, `blank` and `trim`, and
an optional object that holds no value once read, which is not there. A case
can give `payload`: compare it with the payload of a view of the case's value,
with numbers compared by value. A case without issues answers with that
payload too, or with `validated` where the case gives one, for a `oneOf` whose
branch only judging the value tells, or with the value itself where it gives
neither. Compare both `validate`'s value and what `parse` returns. JSON has no `NaN`, so cover it in a test of
your own: a number field with `blank: absent` that holds one is absent.

A case can give `diagnostics`, the codes of the error diagnostics validating it
reports, each once however often it is validated. Compare them unordered when a
case gives them. They name a schema that fails values closed: a pattern that
does not compile with JavaScript's `u` flag (`schema_pattern_unsupported`), a
mutation whose operations cannot be applied (`schema_mutation_error`, with a
`refineError` issue), and a value nested more than 128 references deep
(`schema_reference_depth`, with a `refineError` issue), a keyword, a format or a
source this release does not read, or conditions holding a construct the SDK
does not read (`schema_keyword_unsupported`), and a limit
that is missing (`schema_read_missing`) or of a type its keyword cannot use
(`schema_read_invalid`), each with a `refineError` issue. A check in code that
throws reports `schema_check_error` in the same way, though no case gives one,
since cases carry no code. The mutations that cannot be applied are one the SDK
refuses, and one whose path reaches nothing, as `runtime.md` says: a `set`
under a field that is not there, past a list's end or by a selector that finds
nothing, an `append` or a `removeValue` to a list that is not there, an
`append` to what is not a list, a `remove` of a key that is not there, a
`remove` or a `before` past a list's end, and a path past a reference that
reaches nothing in that use. Two cases beside them
pass: a mutation that does not match the value fails nothing, and a `set` adds
a key or an item at a list's end that a later operation reaches. Other cases pin
patterns read with `u` and the `$`, `\s` and `.` rules in `runtime.md`, `-0`
equal to `0`, numbers as doubles, `format` holding issue entries back,
`additionalProperties` other than `true` or a schema taking no extra key,
conditions as JSON text, titles in params, and the rules JavaScript ignores,
such as rules beside a reference.

`@featurevisor/schemas` runs every case. Lint runs those without mutations,
issue entries, values that are read or diagnostics, through both its checks: the yes or no check,
which validates with the package's engine, and the check that words issues for
variable values, which must pass and fail alike. Lint reports a schema that
fails closed as an error of the schema, reads a pattern that compiles only
without `u` as its rewrite while it warns, and does not blame values for
either. Native validators run every case.

## Schemas evaluations

`schemas-evaluations.json` uses `kind: "featurevisor.schemas-evaluations"` and
`schemaVersion: 2`, for schemas packages whose validations answer through the
module API's `evaluate`, as "The evaluation contract" in `runtime.md`
describes. Reject an unsupported kind or version before running any case.

For each case, create an instance from the fixture's `datafile` and `context`,
collecting the codes of diagnostics at level `warn` and above. Add the case's
`modules` in order, each an `afterEvaluation` that returns, for an evaluation
of its `type`, a copy with the fields in `set`, and every other evaluation as
it is, or a `beforeEvaluation` that adds its `context` to the one of an
evaluation of its `type`. Then add a recording module whose `observeEvaluation` records each
observation as `sdk-observations.json` does: `type`, `key`, `source`, `reason`
and `value`, which is `enabled` for a flag and `details` for an extension's
evaluation, left out when absent. Create the schemas package on the instance
and validate the case's `value` against its `schema` once. A case with `child`
does so on a child spawned with its `context` and `stickyFeatures`, and records
each observation's `context` too.

Compare the result's issues with `issues` as an unordered list, by `path` and
`code`, and by `mutation` when the expected issue gives it. Compare the
observations with `observations` in order, a schema's `details.issues` as an
unordered list, and `details.hash` left out, or null where a language has no
absent field, when the expected details have none. Compare the diagnostics
with `diagnostics` as an unordered list.

The cases pin what a schema evaluation tells observers: `valid`, the schema's
`hash` and each issue by path, code and mutation, never a value or a message,
`schema_not_found` with no hash, a feature a mutation's condition reads
observed first as a `dependency`, a condition that fails, such as a dependency
cycle, failing the value closed with one `refineError` at the root and one
`evaluation_error`, and the result built from what `afterEvaluation` returns:
`valid` passes the value, and `invalid` with no issues fails it closed. Those
with a child pin that modules see its context and sticky values, and that what
`beforeEvaluation` answers stands over both.

## Schemas on a child

`schemas-children.json` uses `kind: "featurevisor.schemas-children"` and
`schemaVersion: 1`. For each case, create an instance from the fixture's
`datafile` and `context`, collecting the codes of diagnostics at level `warn` and
above, and one schemas instance on it. Run the case's `steps` in order, with
`spawn`, `setContext`, `setStickyFeatures` and `setStickyVariables` as in
"Extensions". `validate` checks `value` against `schema` with the step's
`context`, through the schemas of the instance or the child `on` names, and
compares each issue's `path`, `code` and `mutation` with `issues`, in any order.
`setDatafile` gives the instance `datafile`, and `setContext` replaces the context
with `replace`. `subscribe` listens to the handle of `schema` on the instance or
the child, once for each, and `unsubscribe` stops that. `heard` compares how often
the listener was called since the last `heard` with `times`, without reading the
handle first, so a listener that was not called is not hidden by a right answer.
`close` closes the child. Run every case twice, once asking each child for the
instance's schemas and once making schemas on each child, since both answer alike
and report alike.

## Schemas on a built datafile

`schemas-datafile.json` uses `kind: "featurevisor.schemas-datafile"` and
`schemaVersion: 1`. Its `datafile` is what the CLI builds from the project in
`scripts/fixtures/schemas-datafile-project`, with conditions as JSON text, as
Core writes them by default. Each case validates its `value` against `schema`
with an instance created with its `context`, and compares the issues in order,
messages included, the default ones too. `members` records what handles of its
schemas, their fields and views with an input describe: `path`, the field keys
in order, `constraints`, `options`, `renderAs`, `reads`, `annotations`, `hash`,
`dependents` by each read, `progress`, `excluded`, `payload` and
`startingValues`, with null for what there is none of. `starts` gives what a form
starts with from a `saved` value, or none, in a `context`: compare
`startingValues`, and check the saved value is as it was. `forms` gives what
`fromFormData` reads from `data`, the names and texts a browser posts in order.
`paths` gives the `path` and `name` of the handle `field` gives for a path as a
form writes it, quoted keys included, and the path written back quotes a key
a path would read otherwise.

Every SDK answers the same in the sections that follow too, each in its own
idiom.

- A case's `issues` are also the JSON every SDK writes for an issue, with
  `mutation` left out when no mutation named it, and `flattened` is what
  flattening them gives, `formErrors` and `fieldErrors`, as JSON too.
- A `forms` entry's `body` is the same form as a raw
  `application/x-www-form-urlencoded` body, decoded as `URLSearchParams`
  decodes it: a plus is a space, a bad escape stays as written, bytes that are
  not UTF-8 read as U+FFFD, and an empty pair names no field. An SDK that
  reads a raw body checks it gives `value`.
- `merged` puts a server's own issues, `extra`, each built from a path, a code
  and a message, before the issues validating `value` finds, orders them all
  by the schema's handle, which keeps that order between issues at one field,
  and gives the order as `[path, code]` pairs and what flattening them gives.
- `farIndexes` validates `value` with the field handle `field` names in a view
  of `input`, for an index far past the end of its list too, which is judged
  alone, and at once.
- `viewFields` validates `value` in the same way, where the objects around
  the field have `issues` entries: an entry whose `path` is the field, or lies
  inside it, judges the view's whole input with `value` in the field's place,
  waits for the issues of shape of the fields it reads, as validating the
  whole value does, and reports at a path that starts at the field. An entry
  about another field reports nothing there. A field handle outside a view runs
  no entry of the objects around it, since it has no input to judge one on.
  An entry reports at a field that is empty too, and a field an optional object
  requires is asked for only once that object holds a value.
- `formsUnderMutations` has a `datafile` of its own, whose variants mutations
  append for a segment and for a field's value. Each case reads its raw `body`
  with `fromFormData` on the handle of `schema`, given `{ context }`, and
  compares `value`: a variant's fields are read once the context, or what was
  read, says the variant applies, and are names the schema lacks otherwise.
- `openKeys` has a `datafile` of its own with an open object that requires a
  key. A case without `field` validates `value` with the handle of `schema`,
  and one with it validates `value`, or nothing where it has none, with the
  handle `field` names, in a view of `input` where it has one. Compare
  `issues`, messages included: a key the object requires is worded by its own
  key in `messages`, and a value by `"*"`, alike in both.
- `diagnostics` holds schemas a build never writes, and ones whose reads have
  no value. Create an instance for each case with the `first` datafile and
  `context`. Validate the case's `value` with `schema` twice, and once more
  after setting the `second` datafile, which holds the same schemas. Compare
  the diagnostics whose code starts with `schema_` each time, by level, code
  and details and as an unordered list, with `first`, `again` and `renewed`,
  and the `issues`, which are the same every time. A failure is told once for
  each datafile, so one an SDK keeps with the rules it compiled is told again
  after the next, and a limit left out is told every time.
- `byValue` has a `datafile` of its own. Its `forms` read each raw `body`
  with `fromFormData` on the handle of `schema`, or on a view of `input` where
  the case gives one, and compare `value`, then validate it and compare
  `issues`, messages included. They pin what reading by the value says: a
  row and an open object's value read under the mutations their own value
  brings, a gift line's message and unticked card included, with rows posted
  under far indexes and out of order found by their places; a field several
  variants share read by the variant the value chooses, so `0042` stays text
  for a bank and is 42 for a card; an all empty row of nullable objects kept;
  an optional object nothing was posted for left out, and one something was
  posted for read whole; the keys of an object that allows any value read as
  text; a box read as false and a yes or no question left missing; quoted
  keys; and readings that go round ending at the first reading seen again,
  the same from every view. Its `fields` describe the handle `field` names,
  in a view of `input` where the case gives one, in an instance with
  `context`: compare `path`, `renderAs`, `constraints`, `annotations`,
  `reads`, `dependents` by each read and `progress`, and where the case gives
  a `value`, the `issues` validating it finds. They pin a box against a
  question, a field of an object that allows any value, `readOnly` reaching
  the fields inside an object, a choice a lookup took away counting as
  missing, quoted keys in every path, and a missing field that tells
  variants apart naming a mutation only where it changes which branches
  there are, never one inside a branch, with `mutation` left out of an issue
  no mutation named. Its `starts` compare
  `startingValues` from `saved`, where an optional object saved with no value
  at all starts as one nothing was saved for, and one that holds only an
  excluded field's value starts from it. Its `dependents` give, for a `path`
  of `schema`, the list of paths its `dependents` returns, in order: a group, a
  nested group, a list, a row of a list, a field inside a row, a key of an open
  object, and a path the schema lacks, where what reads inside a group or a
  list counts and the paths at or inside it do not.
- `keptRevision` sets each step's `datafile` in turn, all with revision `1`,
  on one instance created with the first and `context`, and keeps one handle
  of `schema` from the start. After each step, compare `versionChanged`,
  whether the handle's version differs from the one before the step, since
  the version's text is each SDK's own, then `constraints`, and the `issues`
  validating `value` finds. A datafile that changes the segment a mutation
  reads changes both, and one with the same content changes neither.
- `translations` validates `value` with an instance whose last wording step,
  `translate`, answers `code|message` for every issue but `required`, for
  which it answers nothing, and gives the messages, compared as an unordered
  list like the issues they word.
- `updates` sets each step's `datafile` in turn on one instance, every one with
  the same revision, and validates `value` with one handle kept from the
  start, which must read each datafile's own schema.
- `codes` lists every issue code and every kind a field renders as, which an
  SDK's constants name, no more and no fewer.
- `checks` has a `datafile` of its own, and runs checks in code. Each case makes
  the handle of `schema` with its `refine`, each a check with a `key`, a `path`,
  and maybe `reads` and a `message`, that answers `answer` whatever it is given:
  `true`, `false` or `{ params }`. Its `optionSources` are the same with a
  `lookup` that finds a choice, or none, as `finds` says, or with only a
  `search` where it says nothing. Validate `value`, or with a `field`, that
  field's, in a view of `input` where it has one. Compare `issues` in order,
  messages included, and `asked`, the key of each check that ran with the value
  it was given, as an unordered list. `reads` is the handle's, as an unordered
  list, and `dependents` gives what the handle answers for each path, in order.
  They pin what is asked and what holds a check back, that one place stops at
  its first failure, that params never replace `refine` or `title`, that an
  issue names a list's item and an open object's value as a rule's does, and
  which checks to ask again when a field changes.

After building the packages, regenerate it with:

```sh
node scripts/generate-schemas-datafile-conformance.mjs
```

and check it is current with `--check`. Native validators run it as their
differential test against JavaScript.

## Random schemas

`schemas-agreement.json` uses `kind: "featurevisor.schemas-agreement"` and
`schemaVersion: 2`. Its `segments` and `variables` are in the datafile of every
case. Each case adds its `schemas`, a `form` drawn at random and the `shared`
one its fields can reference, and the instance's `context`. The last cases are
written by hand instead, for what random schemas seldom hold, and say what they
are `about`, which a test can name them by. `reads` is what the form's handle
answers, and `values` holds a few values, with what JavaScript answers for each:

- `issues` with their messages, and for a value with any, `flat`, as
  `flattenIssues` gives them, and `ordered`, the paths of the issues as
  `orderIssues` puts them, each once. A value it takes has `validated`, what
  validating it answers with.
- `payload` and `progress` of the view that holds the value, and
  `startingValues` with the value as the saved record.
- `post`, the pairs a browser would post for the value, and `posted`, what
  `fromFormData` reads from them.
- `fields` by path, each a field of that view: its `annotations`,
  `constraints`, `options`, `renderAs`, `excluded`, the `issues` of validating
  its own value there, and its `dependents`, which the form's handle gives. What
  is empty, `false` or without an answer is left out.

Compare `reads`, `dependents` and issues unordered, also inside `flat`, and
numbers by value. Elsewhere null stands for no answer. After building the
packages, regenerate it with:

```sh
node scripts/generate-schemas-agreement-conformance.mjs
```

It is small, so every SDK runs it with the rest of its tests. While porting or
changing a validator, write a longer one and point the port's test at it, with
the path in `FEATUREVISOR_SCHEMAS_AGREEMENT`:

```sh
node scripts/generate-schemas-agreement-conformance.mjs --seed=7 --schemas=2000 --out=/tmp/agreement.json
```

## Native CLI runner contract

`test-checks.json` contains portable check operator and evaluation cases. The
versioned transport from the Node.js CLI to native runners is specified only in
`test-execution.md`. Runners request it with:

```sh
npx featurevisor list --tests --execution-protocol
```

They must validate the envelope before building datafiles and preflight all root
and child references before invoking any SDK getter. A spec whose `_test` holds
a `refusal` fails each case with the `refusal` of its own `_case` and evaluates
nothing, as `test-execution.md` says under "Specs lint refuses". Ordinary
`list --tests --json` output is not a compatibility fallback.

## Authored mutation parity

Example 1 includes the `mutationConformance` global variable and a focused
`mutation-conformance` Target. Its test spec compares complete expected values
for nested first match overrides, continuing mutations and child sticky state.

Build the Node.js packages and the native CLI runners first, then run from the
monorepo root:

```sh
make test-mutation-conformance RUNNERS="javascript go"
```

Omit `RUNNERS` to include all native SDKs. JavaScript always runs as the reference.
The script copies Example 1 to temporary directories and executes the focused
spec with `precomputeMutations` set to both true and false. It checks the emitted
representations, Target dependencies, hashes, explicit expected values and
portable runner reports. It never changes the original project configuration.
The native sweep remains an optional local check outside `make check`, which
runs the JavaScript only mode without native SDK toolchains. CI does not run it.

## Maintaining the supplemental fixture

After building the JavaScript SDK, run:

```sh
node scripts/generate-sdk-v4-conformance.mjs
```

The generator verifies explicit expected results against the current SDK and prints the fixture. Update the tracked JSON deliberately and run `packages/sdk/src/v4-port-conformance.spec.ts`. Keep copies identical in every port which implements this contract. Do not distribute the fixture to older SDK branches as though changing the version assertion completes the port.

Use `node scripts/generate-sdk-v4-conformance.mjs --check` to verify that the
generator reproduces the complete tracked fixture without writing any files.
This catches cases added to the fixture but accidentally omitted from its
generator. Parsed segment expressions may be cached internally during SDK
evaluation; their meaning, variable defaults and mutation operands must remain
unchanged.
