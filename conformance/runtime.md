# SDK runtime conformance

This document defines the portable runtime contract for Featurevisor SDK maintainers. It is independent of any one language's public syntax. The JavaScript SDK is the reference implementation, while the explicit fixture expectations are the executable authority.

This contract concerns generated datafiles and application SDKs. Native CLI test
runners have a separate [test execution protocol](test-execution.md).

## Contract files

An implementation must reject an unsupported contract version before executing
cases.

- `sdk-v3.json` retains its historical filename. Its top level `version`
  identifies the shared baseline contract, including later runtime additions.
- `sdk-v4-cases.json` supplements that baseline with compiled accumulation,
  mutation, path, error and variable prerequisite cases.
- `sdk-stateful.json` uses `kind: "featurevisor.sdk-stateful"` and
  `schemaVersion: 1` for ordered lifecycle and update cases.

The v4 CLI emits datafile `schemaVersion: "4"`. V4 SDKs also read v3 CLI
datafiles, including the historical schema 2 fixtures. Do not confuse a datafile
schema version with a fixture version or the test execution schema version.

## V4 datafile fields

Every selector uses `conditions`: segment membership, feature and global variable
root gates, force entries, traffic rules, feature variable overrides and global
variable override steps. Four leaf kinds share the same expression grammar:

| Leaf      | Shape                                                                  |
| --------- | ---------------------------------------------------------------------- |
| Attribute | `{ "attribute": "country", "operator": "equals", "value": "nl" }`      |
| Segment   | `"audience"`                                                           |
| Feature   | `{ "feature": "checkout", "enabled": true, "variation": "treatment" }` |
| Variable  | `{ "variable": "policy", "operator": "notNull" }`                      |

Bare strings always reference segments, never features. Feature `enabled`
defaults to true. Its optional variation compares the ordinary variation getter,
including features which declare only a disabledVariationValue.
A variable leaf may also specify `feature`, as below:

```json
{
  "feature": "optionalFeatureOwner",
  "variable": "literalVariableKey",
  "path": ["items", 0, "enabled"],
  "operator": "equals",
  "value": true
}
```

`feature` is absent for a global variable dependency. `variable` is always a
literal key. `path`, when present, is an already compiled array of string and
non negative integer components. SDKs never parse authored dotted or selector
notation.
Attribute and variable leaves share comparison operators. Optional regexFlags
belong only to matches and notMatches. Disallowed operators fail the comparison
at every reached leaf under the existing SDK operator policy.

Global variables may contain `overrideProgram`, an ordered array of steps:

```json
{
  "key": "regional",
  "keyPath": ["base", "regional"],
  "conditions": "*",
  "operations": [],
  "onMatch": 2,
  "onMiss": 3
}
```

`conditions` may be an expression, an implicit AND array, or the whole value
`"*"`. The wildcard is not valid inside arrays or groups. Expressions support
`and`, `or` and `not`; NOT negates the AND of its children. Empty arrays and
groups are invalid authoring and defensively false at runtime. Conditions may
be JSON stringified by the builder. Preserve authored order and short circuiting.
An explicit null root gate is not an omitted gate. It fails with
conditions_unmet, preserving null in evaluation.conditions. This defensive
behaviour also applies when reading schema 2 inputs.
Feature and variable leaves use ordinary dependency getters with per root call
memoization and `dependencyPurpose: "condition"`.

Feature evaluation order is sticky state, force, root gate, bucketing, rules,
then variable overrides. Force bypasses the gate. Global variables evaluate
sticky state, root gate, composition sources when present, then overrides.
Override children must also satisfy every ancestor.

At setDatafile and partial update boundaries, normalize legacy `segments`,
attribute `conditions` and `requiredFeatures` selectors into conditions once.
Convert legacy feature strings to `{ "feature": "key" }`. AND new and legacy
fields when both exist; never mutate caller data. Legacy `required` remains
unsupported. Unreleased `requiredVariables` is not read. V4 authoring and
generated output never use any of these legacy selectors.
Legacy empty segment arrays and empty segment AND groups normalize to `"*"`,
preserving v3 matching. Schema 2 segment conditions, force conditions and ordinary
override conditions also preserve their historical empty AND behaviour. New root
gates, traffic conditions and override programs keep empty expressions false,
including when they occur in a schema 2 datafile.

Referenced segments may themselves reference segments, features and variables.
Unknown segments do not match. An active segment cycle fails the complete
evaluation through the ordinary error path, even inside NOT. Retain the session
depth limit and dependency cycle protection for feature and variable leaves.
`keyPath` records authored nested provenance.
`onMatch` and `onMiss` are forward only absolute step indexes and may equal the
program length to terminate. A jump must be an integer greater than the current
step and no greater than the program length. `overrides` remains the legacy
first match representation for datafiles which do not use accumulation. An SDK
must not treat both as two programs to execute.

### Variable types

Variable `type` values are `boolean`, `string`, `integer`, `number`, `array`,
`object` and `json`. The v4 CLI emits `number` for numbers that may have a
fractional part. Datafiles built earlier, including every v3 datafile, say
`double` instead. Treat both spellings identically in both schema versions.
Typed getters such as getVariableDouble keep their names and return the same
values for either spelling. Never reject a datafile because of `double`.

## Composed variables

The JavaScript implementation supports composition. Native implementations must
add and verify this capability before consuming datafiles containing `compose`.
The separate `sdk-composition.json` capability fixture tests composition and
overrides. Passing only the historical baseline fixtures is not evidence of
composition support.

A composed variable has optional hash and deprecation metadata, and either a
nonempty `compose` list or a source variable key string. It has no defaultValue.
Optional root conditions run before any source is read. When unmet, return the
optional disabledValue, otherwise null. Validate disabledValue against the
source or inferred composition schema. An optional `overrideProgram` transforms
the evaluated source value after a matching gate.
Caller or module defaultVariableValue options do not replace that null result
from a missed composition gate. No composition source is read and no override
runs there. Modules can still explicitly transform the final evaluation result.
The list form has `type: "object"` and assembles a flat object.
Each entry has a literal output `key` and one reference:

| Reference                                                        | Getter result                    |
| ---------------------------------------------------------------- | -------------------------------- |
| `{ "key": "enabled", "feature": "checkout" }`                    | Feature enabled state            |
| `{ "key": "layout", "feature": "checkout", "variation": true }`  | Feature variation                |
| `{ "key": "label", "feature": "checkout", "variable": "label" }` | Feature variable                 |
| `{ "key": "policy", "variable": "deliveryPolicy" }`              | Variable without a feature owner |

The builder sorts entries by ordinal property order. Property names are literal,
including dots and slashes. Empty names and `__proto__`, `constructor` and `prototype`
are invalid. Authoring rejects them. JavaScript also fails the whole evaluation
for unsafe properties in externally supplied datafiles.

The string form, such as `compose: "deliveryPolicy"`, calls the ordinary variable
getter for that literal key. Dots and slashes are part of the key, not paths.
The builder emits the source's type, following chains of compositions. Return
its evaluated value directly, including false, zero, empty strings, arrays and
null. Do not wrap it in an object or flatten it. JSON sources are decoded by
their own getter exactly once, including when their decoded result is a string
such as `"null"` or `"123"`. Composed getters and variable condition comparisons must
not decode that result again.

Evaluate each source through the existing module pipeline with the composition's
effective context and sticky state. Do not pass the outer getter's explicit
default to a member. False flags and null values are successful member results,
not gates. JSON variable getters decode their value. Disabled feature fallbacks
and module supplied null variations behave exactly as ordinary getters do.
Whole variable sticky state bypasses assembly and overrides. Nested compositions are allowed
when acyclic. The map output is one fresh ordinary object, without flattening
or merging source objects. The string output retains ordinary getter ownership.
Its detailed reason is `variable_composed` unless an
override matches, in which case it is `variable_override_rule`.

Evaluate all members before running any composed override. The program follows
the same first match, nested child and continuation control flow as ordinary
variable programs. Its initial value is the assembled object or evaluated
string source, not a static
default. Match conditions through the normal runtime pipeline.
Record matched keys and paths with the existing override metadata. A nested
composition consumes the final overridden source value. Do not reevaluate
sources to explain or replay this input.

Composed overrides always run at runtime, regardless of `precomputeMutations`.
They use existing operation formats and forward jumps, not a second interpreter.
Use immutable path copying so a mutation does not change a borrowed source,
another property or alias sharing it, or a sticky source. Literal root replacement for the
map form also returns a fresh ordinary outer object. For the string form,
replacement has ordinary variable ownership and may be scalar, null or an array.
Descendants can remain borrowed, just
as unmodified source values do. The whole variable sticky and module return
ownership policies remain unchanged.

Authoring preserves the inferred property set and member types for map composition.
Whole map replacements must supply all declared properties without adding others.
String compositions infer the evaluated source schema and validate replacements
and mutation operations against it. JSON source shapes remain unknown rather
than being inferred from their current literal default. Getter members can be
null except feature flags. Decoded JSON members have no statically known shape.
Known mutation paths, required properties and operands are validated during
lint. Literal dotted properties still require whole replacements or a simpler
property name when mutation path notation would be ambiguous. Do not add runtime
schema checks or pretend that lint can prove every result of a dynamic source.

Members retain normal getter ownership. In JavaScript object and array results
are borrowed and must be treated as read only. Do not deep copy them simply to
memoize a composition. Prerequisite comparisons still store owned snapshots.
Memo entries distinguish the two purposes, dependency and requester identities,
context and state generations. They live only for the current public call and
are released on success or failure. Multiple properties or aliases may share source objects.

Internal module options include the immediate `dependencyOf` and a
`dependencyPurpose` of `composition` or `condition`. Direct application calls
have neither. Composition consumes values rather than gating eligibility, so
tracking modules must not automatically discard every internal evaluation.
Callbacks must remain stable for equivalent inputs within a call. Setter or
context changes can affect later members, so assembly is not a transactional
snapshot. Independent public calls from callbacks still start fresh sessions.

Cycles and dependency depth beyond 256 internal handoffs fail the complete
evaluation. No successful partial composition is published. Normal source
getter errors retain their false or null fallback. A later independent call
must not retain failed session state.
The bound counts active getter and segment frames, not attribute comparisons.
An optimized terminal attribute segment does not enter another frame. Include
both wildcard and attribute terminals in boundary tests rather than treating
every segment name as an additional recursive handoff.

A failed dependency session reports one `evaluation_error` diagnostic, from the
public call that started it. Nested getters propagate the failure without
reporting it again. Each independent public call reports its own failure.

Preserve the host application's runtime resource settings. In Python, the
interpreter recursion limit can stop very deep chains before the logical
256 handoff bound. Native threads can also be smaller than the bound needs,
such as 512 KB threads on Apple platforms and in mobile .NET. Detect stack
exhaustion before it happens and report it as an error evaluation, never a
process crash, an exception from a public getter, a partial composition or a
successful negated dependency. Do not raise the process wide recursion limit
from SDK code. Later independent evaluations must still work. Lint and build
reject static chains beyond the bound, so a chain of exactly 256 handoffs stays
valid. Lint also warns above 32 handoffs. Measured release builds evaluate
that depth on a 512 KB thread, Swift with the least margin at about 33. Swift
debug builds reach about 20, and smaller host stacks can fail sooner, so the
warning is advice rather than a guarantee.

Dependency closure, hashes and change notifications include every source and its
transitive dependencies. Root filtering cannot remove required sources. Feature
exposure and archiving remain authoritative, and building an incomplete selected
composition fails. Target filtering does not project individual feature fields
and is not a confidentiality boundary. Plain composition needs no mutation
precomputation. Composed overrides reuse the existing runtime mutation operations.

The JavaScript OpenFeature provider resolves compositions through its normal
variable key path and maps `variable_composed` to `TARGETING_MATCH`.
Matched composed overrides also map to `TARGETING_MATCH` using their existing
`variable_override_rule` reason.
Provider JSON normalization must not decode an already evaluated composition
again. A string alias can return a plain string such as `"null"` from a JSON
source. A null alias uses the provider's existing default value policy, just
like an ordinary null variable.

## Shared experiment allocation

Traffic percentages control enabled state. Variation assignments use the
ordinary traffic `allocation.range` values. Unknown feature metadata does not
alter either evaluation.

For mutually exclusive experiments, use one ordinary allocation feature with
variations for each experiment and, when needed, an explicit holdout variation.
Each dependent feature requires its corresponding allocation variation through
feature leaves in its root conditions. Hashing that shared feature gives one assignment
for the same context. Do not infer mutual exclusion from identical `bucketBy`
attributes on independently bucketed features. Sticky values, force rules and
application modules can override normal evaluation, so keep those consistent
with the intended allocation policy.

## Getter semantics

An SDK exposes ordinary getters and detailed evaluators for:

- feature enabled state;
- feature variation;
- variables owned by a feature;
- global variables.

Ordinary getters project the detailed result into a safe value. A missing or
failed flag returns false. A missing or failed variation or variable returns the
call's explicit default when supplied, otherwise null. That holds whatever
failed: a module's `beforeEvaluation` or `afterEvaluation`, the evaluation
itself, or its dependency session, for a feature's variable and a global
variable alike. The detailed evaluation carries the default too, with reason
`error`, so a detailed getter, the ordinary getter and observers agree. False, zero, an empty
string, an empty array, an empty object and explicit null are values and must not
be replaced by truthiness based fallback logic.

Detailed evaluations preserve their reason, relevant entity metadata,
provenance and error. Global variable outcomes distinguish at least sticky,
missing, unmet root conditions, default,
matched override and error paths. Exact expected fields are fixture driven.
Extra diagnostic metadata may be present unless a native API promises an exact
shape. Portable field presence comparisons apply to `conditions` only,
including an expected explicit null. Other supplied fields compare their JSON
values and types, with integer and floating representations of the same number
equal. Typed nullable evaluation fields need not preserve the distinction
between omission and null.

Evaluation order is:

1. Merge instance and call context according to the SDK's public API.
2. Run module `beforeEvaluation` hooks in registration order.
3. Resolve sticky state for the requested entity.
4. Resolve the entity, force selection and root gate in the order above.
5. Evaluate the first match representation or compiled accumulation program.
6. Build one final detailed evaluation, with `key` set.
7. Run module `afterEvaluation` hooks in registration order.
8. Report the final diagnostic.
9. Once the evaluation's dependency session has ended, run module
   `observeEvaluation` hooks, as "The evaluation contract" describes, and return
   the ordinary or detailed result.

The `beforeEvaluation` and `afterEvaluation` phases each iterate the module
membership at the start of that phase, in registration order. Where an
evaluation uses bucketing, the `bucketKey` and `bucketValue` phases each use
their own starting membership. Adding or removing a module while a phase is
running does not change that phase's iteration. A newly
added module does not join the running phase, and a removed module remains in
that phase's starting membership. The next phase uses the membership installed
when it starts.

A module installed during a diagnostic or dependency read can receive the after
callback of an evaluation already in progress, even though it did not receive
that evaluation's before callback. A module removed before the after phase
receives no after callback. Do not retain an evaluation start snapshot for the
later phase. This membership rule does not change callback error handling or
instance closure semantics.

Intermediate accumulation matches are not published to callbacks. A late error
invalidates the whole evaluation and must not expose a partial value or partial
provenance.

Defaults supplied to one getter are local to that outer request. A prerequisite
evaluation uses ordinary getter semantics with shared context,
modules, diagnostics and relevant sticky state, but without the parent's
feature key, variable key, default variation or default variable value. This
prevents a caller default from satisfying a missing prerequisite.

## Request scoped prerequisite evaluation

Every public evaluation begins a fresh session, including an independent public
getter called from a module callback. Only internal prerequisite calls inherit
the active session. Never keep its active stack or value memo on the instance.
Concurrent requests and parent or child instance calls must not share them.

Memoize completed prerequisite results for equivalent inputs within that session.
The identity includes evaluation kind, feature and variable keys, effective
context, sticky feature and variable state, and relevant instance state changes.
When callbacks can observe `dependencyOf`, its immediate requester identity is
also an input. Do not include the entire ancestry: shared dependency graphs must
not expand into exponentially repeated evaluations.

Module options for internal prerequisites contain `dependencyOf`, with `type`
and the applicable `featureKey` and `variableKey` of the immediate requester.
It is absent on independent application calls. Use idiomatic field naming in
native SDKs. Track both original and callback transformed identities for cycle
detection. A module changing an identity must not hide a cycle.

Fingerprint supported context values by content, not mutable object identity.
Distinguish absent, null, boolean, numeric, string, array and object values.
Object key order is immaterial. Unsupported host values may bypass memoization;
they must not collide through string conversion. State changes during callbacks,
including datafile, context, sticky and module changes, must invalidate affected
memo entries before another dependency read. Module transformed context and
sticky values remain part of the effective input.

Sticky maps and their nested values are read only once supplied to the SDK.
Use sticky setters for changes. Implementations may compare their references
and owner generations instead of traversing every entry per prerequisite.
Module replacements of a sticky map must also be distinguished. Do not copy
unrelated sticky entries on the evaluation hot path.

Regression tests should guard this complexity property independently of machine
speed. Instrument traversal or ownership boundaries to prove that increasing
unrelated sticky entries does not increase prerequisite snapshot work. Cover
primary instances and children, feature and global variable sticky maps, and
state changes between repeated reads. Keep wall clock benchmarks separate from
deterministic correctness tests.

Store only the result needed by the getter, not whole datafiles or feature
definitions. Do not expose cached mutable values to callbacks or callers.
An owned result snapshot can be shared between private, read only prerequisite
comparisons without being copied on each cache hit.
Cache hits do not repeat evaluation hooks. Hooks should not depend on invocation
counts; tracking hooks should skip `dependencyPurpose: "condition"` calls when
measuring direct application exposures. Composition dependencies remain distinct.
Evaluate every condition expression in authored order without reordering leaves
at build time. Put cheap attribute leaves first when appropriate. Short
circuiting must skip all later dependency callbacks when the outcome is known.

Modules must produce stable results for equivalent inputs during one public
evaluation. Object identity and mutable external state are not memo inputs.
If a module reads changing application state, pass the relevant value through
context instead. SDK setters invalidate affected reads, but the SDK cannot
observe arbitrary changes to state captured by a callback.

Release session state on successful and exceptional exits. Retaining public
module options must not retain private request memos, active frames or callbacks
that keep the instance alive. In concurrent runtimes, release instance locks
before invoking application callbacks.

## Conditions and errors

SDKs consume datafiles generated by the Featurevisor CLI. Full structural
validation belongs to CLI linting rather than every runtime evaluator.
Handwritten datafiles with duplicate JSON keys or unknown composition entry
kinds are outside this contract. Do not use their platform specific outcomes
as portable behaviour. This does not weaken the selector parse failure,
unknown condition and dependency error guarantees below.

### Conditions an SDK does not know

A newer CLI may write conditions an older SDK cannot read. Such conditions
fail closed: the selector they belong to does not match, through `not` groups
and segment references too, exactly as a selector that fails to parse. Other
selectors and entities keep working. A selector holds a construct the SDK does
not know when any of its objects has:

- no key naming a comparison kind the SDK reads (`attribute`, `variable`,
  `feature`, or a reader's key in extension conditions), and no `and`, `or` or
  `not`
- a key its kind does not list. An attribute comparison lists `attribute`,
  `operator`, `value`, `valueFrom` and `regexFlags`. A variable comparison
  lists `variable`, `feature`, `path`, `operator`, `value`, `valueFrom` and
  `regexFlags`. A feature comparison lists `feature`, `enabled` and
  `variation`. A reader's comparison lists its key, `operator`, `value`,
  `valueFrom` and `regexFlags`. A group lists only its own `and`, `or` or
  `not`. The kind is the first of `attribute`, `variable` and `feature` the
  object has, so `{ feature, variable }` is a variable comparison
- an `operator` string the SDK does not know
- a `valueFrom` that is not an object naming one source the SDK reads, as
  text, with only that source's keys. The source is the first of `feature`,
  `attribute` and `variable` it has, or else a reader's key, so
  `{ feature, variable }` reads a feature's variable. `{ attribute }` and a
  reader's key take nothing beside them, `{ variable }` takes `path`, and
  `{ feature }` takes `variable`, which it needs, and `path`

Segment keys, `*`, null and other values that are not objects keep the answers
they have always had. Check each selector when its entity is normalized, on
first read for schema "4" and on loading for schema "2", so evaluations pay
nothing. Report `condition_unsupported` at warn level once per entity load,
with details holding entityType, entityKey, construct, a free text description
of the first construct found, and featurevisorVersion when the datafile has
one. A description that lists an object's keys lists them in order of code
points, and of several keys a kind does not list it names the first in that
order, since several languages keep no written order of a map's keys. Extension conditions are checked the first time each conditions object is
matched with each set of reader names, since a leaf only a reader answers is
unknown without that reader, and report the same code with the extension's
type, and its key when given, as entityType and entityKey. Each entry
reports a construct at most once per conditions object and set of reader
names, and an SDK may report it once per entry, readers and construct
instead, so the same construct in several conditions of one entry reports
once. An SDK may check and report them again after its datafile changes.
Whatever it remembers to check and report once, it bounds, and when that
memory is full it starts over: a construct may then report once again, but
never on every call, and a construct it has not reported before always
reports. It never stops reporting at a bound. `conditions-value-from.json`
pins these cases.

Normalize schema version "2" datafiles eagerly on loading and store their
selectors in the unified shape. Schema version "4" entities are normalized
on first read and cached. Partial updates invalidate only incoming entities.
Retained definitions keep their semantics across mixed version updates without
retaining per entity version metadata. Never mutate caller supplied definitions.
Segment change detection compares stored JSON. Switching between parsed and
stringified input may announce an additional change even if results are equal.

Malformed stringified selector JSON fails the whole selector, not the datafile.
Represent the parse failure explicitly so negation cannot turn it into a match,
including through segment references. Other selectors and entities keep working.
Report `conditions_parse_error` at error level once per selector per entity
load: during setDatafile for schema "2", and on first read for schema "4".
Details contain only conditions with the original string, entityType and
entityKey. Do not include location paths. Store accepted legacy definitions
before reporting their diagnostics. Cache normalized v4 entities before
reporting so callbacks can safely read them again. Dependency indexing reads
only conditions, parsing stringified v4 selectors without warming these caches
or emitting parse diagnostics. V3 selectors are already converted before indexing.

Feature flags and global variables report `conditions_unmet` when their root
gate fails. `evaluation.conditions` records the normalized root expression,
including object feature leaves for legacy feature strings. The old reasons
and evaluation fields are not aliases. Variation and feature variable
evaluations retain their existing disabled result reasons. Ordinary global
variables retain disabledValue and useDefaultWhenDisabled behaviour.

Feature leaves evaluate enabled state and, when present, variation.
Variable leaves call the ordinary feature variable or global variable
getter, then apply their compiled path and condition operator.

### Malformed comparisons

Lint refuses comparisons that are written wrongly, and Core never writes one,
but a datafile written by hand or an extension's conditions built in code can
still hold one: a comparison with no `operator` or one that is not text, an
attribute named by something other than text, a feature leaf whose `enabled`
is not true or false or whose `variation` is not text, a group whose value is
not a list, a variable path with a negative number or a fraction in it, or a
read of a variable that does not exist. Such a comparison does not match, and
it never fails the evaluation: the next rule, override or condition is tried,
as for any comparison that does not match, and `not` around it matches. An SDK
may warn about it, with `condition_match_error` or `variable_not_found`, or
not. Other shapes lint refuses, such as `exists` beside a `value` or `equals`
with no `value`, have no portable answer: SDKs may answer them differently.
One shape keeps failing the evaluation, as it has since schema "4": a path
given as text rather than compiled, which `sdk-v4-cases.json` pins with reason
`error`. `conditions-value-from.json` pins the shapes above in its `malformed`
group.

### Comparing two reads

An attribute or variable comparison takes a literal `value`, or `valueFrom`
naming where its other side is read: `{ attribute }` from the context, with
dots into objects, `{ variable, path? }` for a global variable, or
`{ feature, variable, path? }` for a feature's variable. Variables are read
through the getters as dependencies, as a variable leaf reads its own, with
the compiled path. A variable with no value, such as a disabled feature's
variable without a `disabledValue`, is missing, with or without a path, though
a variable leaf compared with a literal `value` keeps comparing it as null. A
comparison with only attributes on both sides needs no dependency session.
When the left side is missing nothing can match, so an SDK need not read the
other side.

Both sides compare as written, through the same operator as a literal, with
one rule for a missing side: no operator matches when the left side is
missing, and when only the other side is missing, `notEquals`, `notIn`,
`notIncludes`, `notIncludesAny`, `notContains` and `semverNotEquals` match
and every other operator does not. A null read is present. `matches` and
`notMatches` never read their pattern, and operators that take no value,
`exists`, `notExists`, `isNull`, `notNull`, `empty` and `notEmpty`, never
compare with a read, so none of them match. Comparisons with
a literal `value` keep the answers `conditions-today.json` pins, where a
`notEquals` does match a missing attribute. `conditions-value-from.json` pins
these answers.

When a side is missing, an SDK with debug diagnostics may report
`condition_read_missing` at debug level, with the condition and the side,
`left` or `other`, in its details. The evaluation's own debug diagnostic,
which follows, names the entity and rule. Nothing depends on it, so a port
may leave it out.

Track active prerequisite identities for the complete evaluation chain. A cycle
is an evaluation error, not a null value and not an unmet prerequisite which a
NOT group may invert. Errors while traversing a compiled prerequisite path or
performing its comparison also propagate to the requested evaluation's error
result and diagnostic path.

Keep that distinction separate from an ordinary getter result. When an upstream
getter handles an evaluation or module failure and normally returns null or
false, prerequisites compare that ordinary result, as the portable fixtures
require. Do not add datafile membership checks or reinterpret a completed null
result as an exception. CLI test checks have their own stricter reached error
policy, documented in the test execution protocol.

Use the portable condition grammar from `sdk-v3.json`. Do not substitute a host
language parser with a broader date, semantic version or regular expression
grammar. JSON numbers compare numerically, but booleans do not equal numbers.
Numbers compare as IEEE 754 doubles, as JavaScript reads them, so
`9007199254740993` equals `9007199254740992` and is not greater than it. An SDK
that decodes integers exactly converts both sides before comparing.

### Version comparisons

All six `semver` operators share one comparison. Match the entire input, using
ASCII digits and letters only. Whitespace, trailing newlines, embedded lines
and Unicode digits are invalid. Keep the existing permissive version grammar:
optional `v`, `^`, `~`, `<`, `>` and `=` prefixes, one to four numeric core
components, `x`, `X` or `*` in components after the first, and prerelease and
build suffixes after the third or fourth component. Prefixes do not express
ranges. Build metadata does not affect ordering.

Compare all four core components, with missing components equal to zero.
A wildcard matches the corresponding core component only. Numeric components
compare as decimal integers of arbitrary length, ignoring leading zeroes.
Do not convert them to floating point or a fixed width integer.

A prerelease sorts before the corresponding release, including prerelease `0`.
Compare dot separated prerelease identifiers in order. An identifier is numeric
only if every character is an ASCII digit. Numeric identifiers compare by their
decimal values and sort before nonnumeric identifiers. Other identifiers compare
case sensitively by ASCII order. When all shared identifiers match, the shorter
prerelease sorts first. Wildcards have no special meaning inside a prerelease.
For example, `1.0.0-1a` sorts before `1.0.0-1b`, and `1.0.0-alpha` sorts before
`1.0.0-alpha.0`.

Invalid operands do not match ordinary conditions, including `semverNotEquals`.
In variable condition leaves they propagate as evaluation errors. CLI
checks report a structured comparison error. Negation must not turn a condition
or check error into a successful result.

Date strings use `YYYY-MM-DDTHH:mm:ss`, optionally followed by one to nine
fractional digits, and an explicit `Z` or `+HH:mm` or `-HH:mm` timezone. Calendar
dates must exist, hours stop at 23 and seconds at 59. Offset magnitude cannot
exceed 14 hours. Both the written year and the resulting UTC instant must be
within years 0001 to 9999. Comparisons truncate fractional seconds to the first
three digits, without rounding, for millisecond precision. Invalid
operands make both `before` and `after` false; they must not roll into another
month. CLI validation uses the same format for authored operands and test checks.

`before` and `after` also read a date alone, exactly `YYYY-MM-DD` for a day that
exists, on either side, as midnight UTC of that day. Two dates then compare as
calendar days, and a date with a timestamp as that midnight against the instant.
Nothing else reads one: a value with `format: date-time` is a timestamp, and one
with `format: date` a date alone.

Native date values are accepted only when they represent an instant, with a time
and an offset or UTC. They use the same calendar range and millisecond precision
as strings, including fractions before the Unix epoch. Where a native type
retains a local year or explicit offset, the written year must also be within
0001 to 9999 and the offset magnitude must not exceed 14 hours. Native offset
precision is retained when converting to UTC, before truncating milliseconds.
Native values without a time or a timezone
are not timestamps, and a date alone is read from text only. Plain Ruby `Date`, Python `date` and naive
`datetime`, Java `LocalDate` and `LocalDateTime`, .NET `DateOnly` and unspecified
`DateTime`, and Elixir `Date` and `NaiveDateTime` do not match date comparisons.

| SDK        | Accepted native values, besides portable strings               |
| ---------- | -------------------------------------------------------------- |
| JavaScript | `Date`                                                         |
| Go         | `time.Time`                                                    |
| Swift      | None                                                           |
| Java       | `Instant`, `java.util.Date`, `OffsetDateTime`, `ZonedDateTime` |
| Ruby       | `Time`, `DateTime`                                             |
| Python     | `datetime` with a usable timezone offset                       |
| PHP        | `DateTimeInterface`                                            |
| Rust       | `AttributeValue::Date`                                         |
| Elixir     | `DateTime`                                                     |
| Dart       | `DateTime`                                                     |
| .NET       | `DateTimeOffset`, `DateTime` with `Kind` `Utc` or `Local`      |

Go's zero `time.Time` is the valid instant at the start of year 0001, not a
missing date. Omit the context entry or use a nil pointer for an unknown date.

Authoring lint restricts date and timestamp attribute schemas to `before`, `after`,
`exists`, `notExists`, `isNull` and `notNull`. It validates date enum and const
literals as timestamps. Variable schemas may constrain strings with
`format: date-time`; this remains an authoring constraint, not a datafile field.
Unannotated string variables may still use date comparisons. Context schema
mismatches are nonblocking warnings in lint and CLI evaluation, not new SDK
validation or test runner errors. Datafile builds do not run these lint checks.

For case sensitive matching, portable regex classes `\d` and `\w` mean `[0-9]`
and `[A-Za-z0-9_]`, respectively. `\D` and `\W` are their complements, including inside character
classes. Escaped backslashes remain literal. Native engines must not broaden
these classes to Unicode digits or letters. Three more constructs mean what they
mean in JavaScript, and an SDK whose engine reads them otherwise rewrites them:

- Without the `m` flag, `^` matches at the start of the value only and `$` at
  its end only, never before a final line break. Many engines let `$` match
  there, and Ruby's `^` and `$` match at every line. With `m`, both match at
  every line, as in JavaScript.
- `\s` matches JavaScript's whitespace: tab, line feed, vertical tab, form
  feed, carriage return, space, U+00A0, U+1680, U+2000 to U+200A, U+2028,
  U+2029, U+202F, U+205F, U+3000 and U+FEFF. `\S` matches everything else.
  U+0085 and U+001C are not whitespace.
- `.` matches anything but a line feed, a carriage return, U+2028 and U+2029,
  unless the `s` flag is given.

`sdk-conditions.json` pins each of these. This does not make arbitrary native
regex syntax portable. Unicode case folding, word boundaries and characters
beyond U+FFFF, which JavaScript conditions read as two units, still depend on
the engine. Use explicit classes and shared tests when those distinctions
affect targeting. Do not enable a global ASCII mode to fix digits if it changes
unrelated whitespace matching.

Schema patterns in `@featurevisor/schemas` compile with JavaScript's `u` flag,
so `.` and negated classes read a character beyond U+FFFF as one, as lengths
count it. The same three rules apply, and lint keeps the patterns targets
deliver to what every engine reads alike. A pattern a package cannot compile
fails every value closed, with a `schema_pattern_unsupported` diagnostic.
`schemas-validation.json` pins these.

## Null, missing and paths

Explicit null and a missing path are distinct internal states.

- `isNull` matches explicit null and the ordinary null result of a missing
  variable getter as required by fixture cases.
- `notNull` matches a present, nonnull value, including false, zero and empty
  strings, arrays and objects. It does not match a missing path.
- `exists` is path presence and therefore distinguishes an own null property
  from an absent property.
- Selectors match only an own property. A missing property never matches a
  selector value of null.

After compiled path traversal, an absent component is the internal missing value:
`exists`, `isNull` and `notNull` are false, while `notExists` is true. This is
different from an absent variable key, whose ordinary getter returns null before
the variable condition operator is applied.

Logical NOT around `isNull` is not equivalent to `notNull`: negation can match a
missing path, whereas `notNull` requires presence. Ordinary null returned by a
variable getter remains null; do not add a separate membership check.

String path components address own object properties. Integer components address
array indexes only. Reject negative, fractional or otherwise invalid indexes.
Reject `__proto__`, `prototype` and `constructor` at every object path or
selector property boundary. Missing intermediate components cause the operation
or lookup to miss according to its contract; they must not create an object tree.

For variable condition reads, a canonical decimal string such as `"0"` can also
address an array element, and `"length"` reads its length. Mutation paths keep
their stricter typed distinction between object keys and numeric array indexes.
JSON numeric indexes such as `1` and `1.0` have the same integral value. Native
decoders must not reject the latter solely because it was parsed as a floating
point number. Authoring rejects indexes outside the safe integer range.

Languages which do not naturally distinguish JSON objects from maps or arrays
must preserve enough internal representation to implement these rules. Public
getters may project into idiomatic values only after evaluation is complete.

## Array list membership

`includesAny` and `notIncludesAny` compare an actual array with a candidate array
of strings, numbers, booleans or null. Primitive equality is strict and case
sensitive. JSON numbers compare numerically, but booleans are not numbers.
Structured elements in the actual array do not match primitive candidates.

`includesAny` is true when any candidate occurs in the actual array.
`notIncludesAny` is true when none occurs. Duplicates and ordering do not change
the result. An empty actual or candidate array gives false for `includesAny` and
true for `notIncludesAny`, provided both operands are valid arrays.

Both operators return false for a missing, null or nonarray actual value, a
nonarray candidate value, or a candidate array containing any structured value.
Validate the complete candidate list before returning, even if a match has
already been found, so a malformed entry after a matching primitive does not
become a successful result. Ordinary variable
getter null results are compared as null, without extra entity existence checks.

The same semantics apply to attribute and evaluated variable condition leaves.
CLI checks retain their stricter reached comparison error policy
for incompatible operands, support literal and resolved candidate arrays, and
do not invert comparison errors through logical NOT. Missing check paths retain
their existing false predicate behaviour. Older SDKs do not understand these
operators. Upgrade SDKs before adopting new CLI syntax and keep using
`disallowOperators` until every consumer supports the new operators. SDKs that
report `condition_unsupported` fail closed on unknown operators and leaf kinds,
as "Conditions an SDK does not know" describes, and a target's `engines` keeps
newer syntax from older applications. SDKs released before that have no
uniform behaviour: most return false, which logical NOT can turn into a match,
Java errors on unknown variable operators, and Swift rejects a datafile
containing unknown object form leaves and fails the selector when it is
stringified.

## Emptiness operators

`empty` and `notEmpty` are unary operators for strings, arrays and JSON objects.
They take no comparison value or regular expression flags. Strings count
characters, arrays count elements, and objects count their own enumerable string
properties. Only zero versus nonzero size matters, not a particular character
encoding or count of Unicode code points.

The test is shallow. Whitespace is content. `[null]`, `[[]]` and `{ "x": null }`
are nonempty. Inherited, nonenumerable and symbol properties do not count as JSON
object content. Native date, set and other unrelated host types are not JSON
objects for this purpose.

Both operators return false for null and missing values. Runtime comparisons
also return false for incompatible scalar types such as booleans and numbers.
Linting rejects a known incompatible type, while CLI checks report an
incompatible reached value as a test error. Null and missing remain ordinary
false predicates in CLI checks. Consequently `notEmpty` differs from a logical
NOT around `empty` for null or missing values.

These rules apply to attribute and evaluated variable leaves. Keep the
existing null and presence operators unchanged. Do not implement emptiness using
host language truthiness.

## Accumulation program

The same program format also represents ordinary first match overrides when a
project sets `precomputeMutations: false`. The setting defaults to `true` and
belongs only to project configuration. With `false`, a selected global variable
override tree containing mutations uses this program even without continuation.
Any tree containing `continue: true` uses it regardless of the setting. Literal
only trees without continuation stay as complete values. Feature variable
mutations are unaffected. No SDK option or additional operation is required.

Start with the global variable's `defaultValue`. At each program step:

1. Evaluate the step's conditions in authored order with ordinary short circuiting.
2. If the complete expression matches, apply all operations in order.
3. Record the step's `keyPath`, or `[key]` when no path is present.
4. Jump to `onMatch`; otherwise jump to `onMiss`.

The program is forward only and terminates at its length. Nested authored
overrides are therefore compiled control flow, not a runtime tree. The SDK must
not infer nesting or `continue` from keys. A match may continue to a sibling or
skip descendants solely through the two jump fields.

The final matched step supplies `variableOverrideIndex`, `variableOverrideKey`
and `variableOverridePath`. Program evaluations also expose the ordered
collection of applied paths where the language's detailed evaluation API carries
that field. If no step matches, return the untouched default with the default
reason.

## Mutation operations

Every operation has a compiled `path`. Supported operations are:

| Operation      | Value                                  | Behaviour                                                                                    |
| -------------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| `set`          | any variable value                     | Replace the root or addressed value. An array index equal to its length appends.             |
| `append`       | any variable value                     | Append to the addressed array, creating a missing or null final object property as an array. |
| `prepend`      | any variable value                     | Prepend to the addressed array, with the same final property rule as append.                 |
| `appendUnique` | string, finite number, boolean or null | Append only when strict primitive equality finds no existing item.                           |
| `removeValue`  | string, finite number, boolean or null | Remove every strictly equal item from the addressed array.                                   |
| `before`       | any variable value                     | Insert before an existing addressed array element.                                           |
| `after`        | any variable value                     | Insert after an existing addressed array element.                                            |
| `remove`       | none                                   | Remove an existing property or array element. Root removal is invalid.                       |

Path components are strings, non negative integers, or selectors of this form:

```json
{
  "select": {
    "property": "id",
    "values": ["primary", 1, true, null]
  }
}
```

A selector addresses the first array item whose own named property strictly
equals one of the primitive values. String `"1"`, number `1`, true, false, null
and zero are distinct where JSON permits them. Numbers `1` and `1.0` are equal.

Validate every operation, operand, path component and unsafe key before relying
on whether its path happens to match. A missing selector or intermediate path is
a no op. A null intermediate is a no op. Applying an array operation to an
existing non array value is an error. `before` and `after` require an array
element path. The fixture specifies the remaining edge cases.

## Datafile update acceptance

`setDatafile` and its language equivalents return a boolean acceptance result.
An accepted merge or replacement returns true, including an unchanged datafile.
Invalid input and calls on a closed instance return false. Rejection preserves
the last valid datafile and emits no datafile set event. Validation failures
retain the existing diagnostic. Isolated application callback failures do not
change acceptance of an already stored update. The return value does not indicate
whether evaluations changed. Merge remains the default.

## Immutable defaults and operands

Datafile values are immutable inputs. Never mutate a variable `defaultValue`, an
operation operand, sticky value, module supplied value or caller owned object.
Use copy on write along the changed path. An evaluation which performs no change
may reuse internal references. JavaScript deliberately shares object and array
values rather than cloning every getter result: consumers must treat supplied
datafiles and returned values as read only, copying a value before modifying it.
Native SDKs may provide stronger isolation where that is idiomatic. The portable
guarantee is that evaluation and mutations performed by the SDK do not modify
their inputs, not that every language returns a detached object graph.

Run every v4 case twice through both the ordinary getter and detailed evaluator.
The second result must equal the first and the original fixture datafile must be
unchanged. Apply the same ownership test after partial datafile updates and in
child instances.

## Dependency graphs and hashes

Dependency discovery includes every edge in:

- every root, rule, force and override condition expression;
- segments and every segment, feature or variable referenced by their conditions;
- feature variable override selectors;
- global variable `overrides` and `overrideProgram` steps;
- nested group leaves and every feature or global variable referenced by them.

Builder hashes for a feature or global variable must change when the effective
content or hash of any transitive dependency changes. Filtered and Target builds
must include the complete dependency closure. Cycle validation uses the mixed
segment, feature and global variable graph, not separate graphs which can miss
a cross type cycle.

Hash computation may memoize acyclic dependency results only inside one
synchronous `refreshDatafileHashes` pass over one completed graph. The memo is
created for that refresh and discarded when it returns. Standalone feature or
variable hash calls each create a fresh memo. Never attach the memo to a registry,
datafile or other object whose lifetime can outlive the call, because callers may
mutate the graph between calls. Regression tests must mutate a dependency through
the caller held graph and prove that both a fresh standalone hash call and a new
full refresh observe the change.

For `setDatafile`, compute affected entities from both the previous and next
dependency graphs. This catches added and removed edges. A partial merge updates
only supplied definitions while retaining others. A replacement removes absent
definitions. In both modes, change events include directly changed entities and
their transitive dependants. Perform parsing and validation before swapping the
live snapshot. Rejected input leaves the previous datafile, hashes and event
state intact.

`sdk-stateful.json` is the executable authority for update ordering, event
details and old versus new graph behaviour.

## Modules, lifecycle and concurrency

Modules are registered in stable order. Setup occurs once per owning root
instance. Evaluation hooks and diagnostic adapters must not corrupt the pipeline
when one callback fails. Close is idempotent, invokes module cleanup once,
detaches subscriptions and prevents child bookkeeping leaks.

User callbacks must run without internal state locks held. Take an immutable
snapshot of context, sticky state, datafile evaluation structures and module
registrations, then evaluate outside the mutation lock. Publish a new complete
snapshot atomically for `setDatafile`, context changes and sticky changes. Do not
expose half updated graphs or values to concurrent readers.

These snapshots do not pin a whole public evaluation to its starting datafile.
A definition already selected can finish on that definition, but later feature,
variable and segment dependency reads use the latest accepted datafile, including
updates made by callbacks. Inherited sticky state refreshes after setters without
overwriting a module's explicit sticky replacement. Preserve the effective
context passed through the evaluation. Native concurrency tests must verify safe
complete snapshots without promising that all reads use one datafile generation.

Child instances share the parent's current datafile and module pipeline. They own
their merged context, sticky feature map, sticky variable map and subscriptions.
Root sticky updates do not overwrite child sticky maps, and child updates do not
mutate root state. Closing a child does not close the parent. Closing the parent
must leave no live child subscription which can retain it accidentally.

Use the idiomatic ownership primitive of the language: immutable snapshots and
locks, actors, processes plus ETS, atomic references, or another mechanism with
the same observable guarantees. Conformance specifies behaviour, not one memory
model.

## Extensions

An extension is a package that builds on an instance, such as schemas. It gives
itself to the instance under a name, and applications ask for it with
`getExtension(name)`, or the language's own form of it, such as one typed by
what it returns. `sdk-extensions.json` pins what follows.

- The first extension made keeps the name. A later one leaves it, unless it asks
  to replace it, and giving back a name another has taken since changes nothing.
- When several were made and none asked for the name, the instance warns with
  `duplicate_extension`, the name in its details, the next time somebody asks
  for it, a child included, and once. Nobody is told while nobody asks. Whoever is
  told can close one or choose another, and the lookup then gives what is there
  after that, looking once more and no further.
- A closed extension gives its name back, also when another thread that found it
  closes it before the call that made it has returned.
- A child answers `getExtension` for itself. It gives one made on the child, or
  else one made from the instance's own for that child, the first time it is
  asked, and the same one after that, also once one made on the child has come
  and gone. Once the instance's is another or gone, a child gets one of the new
  one or none. An extension that makes none for children is not found on a child.
- Closing a child closes the ones made for it, never the instance's or one the
  application made on the child, which the application closes.

**On a child.** An extension answers for a child with that child's context and
sticky values, as the child's flags do: conditions, `read` and what a module
sees in `beforeEvaluation`. The module API's requests name the child, and an
answer an extension keeps has to know whose it is, since two children with
equal contexts can hold different sticky values. What depends on the datafile
alone, such as a compiled pattern, is shared by an instance and its children,
so a child for each request costs little.

What a child answers follows its instance's context for every key it has no value
of its own for, while its own `context_set` tells only of its own changes. So an
extension on a child listens to its instance's `context_set` as well, until it or
the child closes, and calls its own listeners only when an answer changed. A key
the child has a value for changes nothing. Sticky values do not reach a child, so
those of its instance need no listener.

## Extension conditions

The module API's `matchConditions(conditions, context, { type, key, readers })`
answers an extension's own conditions, such as a schema's mutations, with the
instance's engine. JavaScript has it today, and a native SDK gains it with its
first extension. Segments, attributes and groups match as they do in features.
Feature and variable leaves read through the getters as dependencies, with
`dependencyOf: { type, key }`, sticky values and modules.

A leaf with a key naming a reader, such as `input`, compares what that reader
returns for its path. Its `value` is always a value, even an object. Its
`valueFrom`, such as `{ input: "password" }`, reads the other side through the
reader it names instead, so two reads can be compared. With `matches` or
`notMatches` such a leaf does not match, since a pattern read from a value is
one nobody reviewed. A leaf whose key no reader names, or a `valueFrom` naming
a source neither the SDK nor a reader knows, is a construct the SDK does not
know, so the whole conditions fail closed as "Conditions an SDK does not know"
describes. A condition that cannot be answered does not match and reports
`condition_match_error` or `evaluation_error`. Conditions may be JSON text, as
Core writes them, whitespace first included, and text that starts like JSON
but does not parse reports `conditions_parse_error` and does not match.

An extension may keep its conditions as an object and change values in it
between matches: each match answers the object as it is then, never a copy an
SDK kept from an earlier match. An SDK may cache by the object's identity what
its shape says, such as whether it holds a construct the SDK does not know and
whether it reads attributes alone. So an extension that changes what kind of
leaf an entry is, or adds keys, passes a new object.

A reader tells an absent value from null. A leaf with no `value` and no
`valueFrom` compares with nothing, as JavaScript compares with `undefined`, so
`equals` matches only an absent read and `notEquals` only a present one, null
included. A `valueFrom` that reads nothing never equals a null read.

A reader's leaf may also compare with an attribute, a global variable or a
feature's variable through `valueFrom`, and an attribute, a variable or a
feature's variable may compare with a reader's key, such as
`{ attribute: "cartTotal", operator: "lessThan", valueFrom: { input: "total" } }`.
Both are read as "Comparing two reads" describes, with its rule for a missing
side. Two of an extension's reads keep the answers above.

An extension answers its conditions in an extension evaluation, `evaluate` or
`read` with `({ type, key, context }, callback)` on the module API, as a getter
evaluates a flag. The request's context is merged over the instance's, then
every module's `beforeEvaluation` runs in registration order with the
extension's `type`, such as `schema`, its entry's `key` and that context, so a
module that adds or changes context does so for every condition the extension
answers, as it does for flags. The callback gets the resulting context, and a
`matchConditions` and a `read` bound to it and to one dependency session, whose
requester is the entry. The scope's `read(source)` gives what a condition's
`valueFrom` reads, an attribute or a global or feature's variable with its path,
and nothing for one with no value, which differs from null. A read that fails,
such as a dependency cycle, fails as a condition does: the whole of `evaluate`,
and in `read` only itself, as no value with an `evaluation_error`. `bucketKey`
and `bucketValue` do not run. `evaluate` answers for the entry, as "The
evaluation contract" describes. `read` reads without answering, such as
describing a form field: the callback's result is returned as it is,
`afterEvaluation` and `observeEvaluation` do not run, and a condition that fails
only fails itself. A feature or variable leaf is evaluated as itself, with its
own modules, never with the extension's key or readers. `matchConditions` called
outside an evaluation runs no module phases. `sdk-extension-conditions.json` pins
these answers for every SDK with an extension, each case answered in an extension
evaluation, some with a module that adds context.

## The evaluation contract

Every evaluation, a flag's, a variation's, a variable's or an extension's, runs
four phases, in order, once each:

1. `beforeEvaluation`, every module in registration order, as "Getter
   semantics" describes. A module changes the options by returning new ones,
   with a new `context` when it changes the context, never by writing into the
   ones it gets: the evaluations of one call may share a context, and the phase
   applies whole or not at all only for changes a module returns.
2. The evaluation: the SDK's own for flags, variations and variables, and an
   extension's callback for its types. `bucketKey` and `bucketValue` run for
   features only, since nothing else buckets.
3. `afterEvaluation`, every module in registration order, each able to replace
   the result. Only for an evaluation that completes: one that fails in any
   phase skips it, a module's failure included and one while evaluating, such
   as a bucket key hook that throws. The call's default values still apply to it,
   as to every failed evaluation. A module that returns no evaluation
   fails it, as one that throws does. A module changes a result by returning a
   new one, never by changing the one it gets in place: an extension's details may
   be shared between evaluations, and an SDK may make them read only, so a
   change in place can fail the evaluation.
4. `observeEvaluation`, every module that has it, in registration order, on the
   result the caller gets, errors included. Its return value is ignored, and
   the evaluation is the caller's own, so an observer reads it and never
   changes it. An exception it throws is caught and reported
   once per module and datafile revision as `module_observer_error`, at level
   `error`, while the modules after it still observe. It runs once the
   evaluation's dependency session has ended, so an observer that evaluates
   starts a session of its own.

**Sources.** `observeEvaluation(evaluation, options)` gets `options.source`
and `options.context`, the context after every `beforeEvaluation`. The source
is:

- `dependency` when another evaluation asked for it, through a feature or
  variable leaf, a composition or an extension's conditions. A dependency is
  observed as an evaluation of its own, before the one that asked for it, and
  once for each evaluation that reads it in a session, since a session
  remembers what each one read, however often. Two evaluations that read the
  same dependency each get it evaluated and observed, since a module may answer
  each of them differently. A dependency
  that fails is not observed: its failure reaches the evaluation that asked for
  it, which is.
- `bulk` for every read `getFeatureEvaluations` or `getVariableEvaluations`
  makes for its result, a child's included. The source goes down the call,
  not on the instance, so a getter a module or an observer calls during a bulk
  read is that code's own read, `application`, as it is on another thread.
- `application` for every other read, a child's and an extension's method
  included.

**The envelope.** Every evaluation has `type`, `key`, `reason`, and `error`
when the reason is `error`. `key` names the datafile entry it read: the
feature's key for flags, variations and a feature's variables, the feature a
module's `beforeEvaluation` redirected to when it changed `featureKey`, a
global variable's own key, and an extension's entry key. A failed evaluation is
named as a successful one would be, after every `beforeEvaluation` that ran:
its `key` and `featureKey` name the feature a module redirected to, and its
observers get the context those modules left. The `beforeEvaluation` phase
applies whole or not at all: when one of its modules throws, none of the
phase's changes apply, and the failed evaluation is named as asked. A global variable's
evaluation has no `featureKey`, which tells it from a feature's variable of the
same name. Feature evaluations keep every other field they have, and an
extension's evaluation carries the extension's answer in `details`. `error`, and
`<kind>_not_found` such as `feature_not_found`, mean the same in every type, so
a module counts failures without knowing which extensions exist.

**Extension evaluations.** `evaluate({ type, key, context }, callback)` on the
module API answers for an extension's entry through the four phases, for a child
when the request names one, as "Extensions" describes:

1. The request's context is merged over the instance's, and every module's
   `beforeEvaluation` runs with `{ type, key, context }`.
2. The callback runs with a scope: the resulting `context`, and
   `matchConditions` bound to that context and to one dependency session whose
   requester is the entry. It answers `{ reason, details }`.
3. The evaluation is `{ type, key, reason, details }`, a new object, and
   `afterEvaluation` runs on it.
4. `observeEvaluation` runs on what the caller gets.

A failure gives `reason: "error"` with the error, and one `evaluation_error`
diagnostic: an exception of a module in any phase, of the callback, or of a
condition that cannot be answered, such as one reading a dependency cycle. A
failed condition keeps the evaluation failed: every later `matchConditions`
call in it throws the same failure, and the answer is `error` whatever the
callback returns, so an extension that catches cannot answer in part. A callback
that answers no reason fails with an error naming `read`, for an extension written
for the released `evaluate`, and one that answers `error` fails as if it had
thrown, so an `error` evaluation always has its error and its diagnostic, and
`afterEvaluation` never gets one. An extension builds its public result from what
comes back, since `afterEvaluation` may change it.

`read` is for what answers nothing on its own, as "Extension conditions"
describes. The dependencies either one reads are evaluations of their own,
observed as `dependency`. `sdk-observations.json` pins what an observer sees, and `schemas-evaluations.json` what a schema validation tells it.

## Schemas validation

`@featurevisor/schemas` and its native ports validate values against a
datafile's `schemas` section. `schemas-validation.json` pins their rules, and
`schemas-children.json` what a child's schemas answer, asked for on the child or
made on it. These behaviours sit beside them:

- `required` lists keys that must be present whatever `properties` holds, so
  an object with `additionalProperties` only, or with no `properties` at all,
  still reports each missing key as `required`.
- Validation follows at most 128 references inside one another, which limits
  how deep a value can nest through them. A tree whose nodes each reference
  the tree's schema can be 128 levels deep, and the node at the 129th fails
  closed with a `refineError` issue and a `schema_reference_depth`
  diagnostic. A loop of references at one value, which lint rejects, reaches
  the limit too.
- What a request can make a validation do is bounded by its size. A branch of
  a `oneOf` judges a value once per validation, whichever branches lead to it,
  so a schema whose branches lead back to it takes as long as the value is
  big, not twice as long with every level. A path of more than 256 steps
  reaches nothing a form holds: `fromFormData` skips a longer name, a field
  with a longer path is judged alone, whatever the view holds, and has no
  `dependents`. An issue's place is found among many others without comparing
  the two lists, and a package keeps the rules of at most 256 combinations of
  a node's mutations, since a value chooses the combination. `limits` in
  `schemas-datafile.json` pins what each answers, in the time a test has.
- A `type` the package does not know fails every value with a `type` issue.
- A field's handle given no value, `undefined` in JavaScript, reads the field
  as absent. It passes unless the object around the field requires it, and
  then reports `required` with the params validating the whole value gives.
- A value is read before any rule sees it, and every rule, condition, lookup,
  entry and check in code sees what was read. Reading never changes the value
  given, and shares with it whatever it leaves as it is, the value itself where
  that is all of it. Reading does three things, at any depth:
  - A field whose node says `excluded: true`, beside a reference too, is not
    there. It is also never required, whatever lists it, and no entry reports
    on it or on a field inside it. `excluded` is set on a field in
    `properties` only.
  - A field whose node, or the schema it references, says `blank: absent` is
    not there when it holds null, a number that is not one (`NaN`), or text
    that is empty or all white space. The value itself and a list's items are
    never absent, so they are read as given.
  - Text whose node says `trim: true` has no white space around it, a list's
    items included. Text left empty is a value unless `blank` says otherwise.
  - A field in `properties` that holds an object, its own, through a reference,
    a nullable one or one with variants, is not there when, read, it holds no
    value at all and the object it sits in does not require it, by `required`
    or by `dependentRequired`. So an optional group nobody filled in asks for
    none of its fields. A value that is `false` or `0` is a value. A list's
    rows and an open object's values are values, so they are never absent.
  - In a view, a field whose object the input does not hold, or holds with no
    value once read, is not asked for, as validating the whole input does not
    ask for it, though its constraints still say what the object requires.
- White space is U+0009 to U+000D, U+0020, U+00A0, U+1680, U+2000 to U+200A,
  U+2028, U+2029, U+202F, U+205F, U+3000 and U+FEFF, the set `\s` matches.
- A `oneOf` has **variants** when every branch is an object, through a reference
  too, and one field has a `const` in each that no other has, a text, a number or
  a boolean. Of several such fields, which lint refuses, take the first by name.
  The node is then one object for a value: the fields, `required` and
  `dependentRequired` beside the `oneOf`, with those of the branch whose `const`
  the value holds, under the branch's messages, mutations and issues. A branch's
  mutation changes what is the branch's own, so one that sets `required` leaves
  the shared keys required.
  - The field that tells variants apart is always required, and takes any
    variant's `const`: a missing one is a `required` issue, and one no branch has an
    `enum` issue with every `const` as its options, titled by each branch's
    `title`. What the node says of the field beside its `oneOf`, such as a title of
    its own, goes with it. Until it is chosen, only the shared fields are judged,
    and no key is an extra one.
  - A field that only variants the value is not have is not there, as an
    excluded one is not: it is left over from another choice, or was filled in
    before one was made. A view gives its handle `excluded: true`, and no entry
    reports on it.
  - A variant can have variants of its own.
- An object that can be null, a `oneOf` of the object and `const: null`, has the
  object's fields, whether the value is null now or not.
- Under any other `oneOf`, a value is read as the one branch that takes its kind says. A
  value whose kind several branches take is left as given, and each branch
  then judges it as that branch reads it. Validating answers with it as the one
  branch that took it read it.
- A node's mutations match the value as it is read, and can change how it is
  read. Reading starts with the mutations that match the value given, and
  reads that value again, from the start, with those that match what was read,
  until the same ones match, at most once per mutation and once more. The last
  of those readings stands, settled or not. Lint refuses a mutation that undoes
  what it matched: one that takes a field away because it is there, by
  `excluded` or by changing which variants there are, or asks for an object
  because it is absent. What is left are mutations that write one list in turn.
- A value without issues answers with what was read, so nothing in it went
  unchecked: `validate`'s value, what `parse` returns and a Standard Schema's
  output are one and the same. Read it once, when validating, rather than again
  for the answer, since a datafile or a context can change while a check waits.
  A field's handle answers with its part, which is nothing for one that is not
  there. Reading a branch's part for the answer matches no mutation again: what
  matched when judging the value still does.
- `withInput(input)` on a field's handle from a view, whose path names one
  place in the view's input, keeps the view's whole input and replaces that
  field's value with `input`, so the mutations of the objects around it still
  read the rest. On any other field's handle the view starts at the field, and
  having no input for what is around it, nothing around it makes the field
  excluded, so it is judged rather than let through.
- A field's handle from a view, whose path names one place in the view's
  input, validates its value in that place: its own node's rules, then the
  `issues` entries of the objects above it, from the view's root down, whose
  `path` is the field or lies inside it, judged on the view's whole input as
  validating it would, with their paths starting at the field. A field's
  handle outside a view runs only its own node's entries.
- A view's `payload` is its input as read, before anything judges it, and a
  field's is its part of that, or nothing for one that is not there. Reading it
  again gives the same. A handle's `excluded` is whether the field, or one it sits
  in, does not apply. Its constraints and options describe it as if it did,
  and `progress` leaves it out. `progress` counts the fields that take a value,
  never an object: a required object's own required fields count instead,
  whether it holds a value yet or not. A field is missing when it has no value,
  when it is a list with nothing in it, or when its value, or every item of a
  list of choices, is no longer one of its choices, those a keyword reads
  included, such as a list a lookup gives for the country chosen. `progress` lists an
  object's keys in the order `required` lists them, then those
  `dependentRequired` brings, and then what the objects in it ask for and what
  the fields hold, by field name in order of code points, rows by index, and
  after the fields `properties` lists, the values of an open object's other
  keys, in the same order. A schema that holds itself counts at every depth its
  value reaches, as validation asks for it there, down to the depth where
  validation stops. No SDK needs the order a datafile's maps were written in.
- A key an open object requires, which `properties` does not list, is worded
  by its own key in `messages`, and its value's rules by `"*"`, alike when the
  whole value is validated and when a field's handle validates the key, and a
  form's messages, in the same shape, win over the schema's. An issue about a
  value of an open object carries its key as `params.key`, never over a
  `key` the issue has of its own, so a message can name it, alike in both and
  for a rule, an entry and a check.
- A key of an open object that allows any value, `additionalProperties:
true`, is a field no rule judges: `field` gives its handle, which takes any
  value and has no constraints, and form data reads its text as it is. Before
  a value chooses one of a node's variants, any key is allowed, but only the
  keys the variants have are fields.
- A list's constraints are `multiple: true`, with its `minItems` and
  `maxItems` as numbers where it has them, read ones included, so a form can
  stop adding rows at the limit and count them.
- `exclusiveMinimum` and `exclusiveMaximum` refuse their own value.
  `multipleOf` holds an integer above 0 and judges the remainder of dividing
  two doubles, which is exact for integers up to 2^53.
- `dependentRequired` requires each key listed for a key the object has. A key
  whose value is null is there. Each missing key is one `required` issue, with
  the first key by name, in order of code points, that brings it as
  `params.dependentOn`, and without it when `required` lists the key itself.
- A `format` names text that operators compare, and there are three. `date` is
  `YYYY-MM-DD` for a day that exists, in years 0001 to 9999. `date-time` and
  `semver` are what date comparisons and version operators read. Any other shape
  of text, such as an email address, is a project's own `pattern`.
- A bound, a length, a count or an `enum` can hold a map in place of its value,
  which is read when validating, in the schema's evaluation, as `valueFrom`
  reads: `{ attribute }`, `{ variable, path }` or `{ feature, variable, path }`.
  `{ lookup, key }` gives a table's entry: `lookup` is one of those or a `table`
  written in place, and `key` one of those or `{ input }`, a field of the object
  around the field, whose text, number or boolean names the entry, through own
  keys only. A missing value, null included, fails the field with a
  `refineError` issue and a `schema_read_missing` diagnostic, or leaves the
  keyword out when `ifMissing` is `skip`, with a `schema_read_skipped`
  diagnostic at `debug` each time, or uses `ifMissing`'s `value`. While the
  field a lookup's `key` reads through `input` has no value, null included,
  the form is not filled in yet, so the keyword is left out and nothing is
  reported, whatever `ifMissing` says, unless it gives a `value`, which is
  used. A key the table lacks is missing as before. A value the
  keyword cannot use fails the field with `schema_read_invalid`, whatever
  `ifMissing` says: a bound is a finite number, a length or a count a whole one
  of 0 or more, and an `enum` a list. An issue's params hold the value read.
- A mutation's path can go on past a `schema` reference, as
  `properties.guests.items.properties.contact.enum` does where the items are a
  reference. It changes that use of the schema alone: keep the rest of the path
  with the reference, and follow it as the schema with one more mutation, last
  in its list, that always applies. The schema's own mutations then apply
  first, and the issue names the mutation the path belongs to. `schema`,
  `messages`, `annotations` and `excluded` beside a reference are the use's
  own, so a path to one of them stops there. Keep no copy of the schema past
  the datafile that holds it, since it can change on its own.
- A mutation's operations apply in order, and each must reach what it
  changes: every part of its path is there once the operations before it have
  applied, but for a `set` that adds a key to an object or an item at a list's
  end. A path past a reference must reach into that use of the schema. An
  operation that reaches nothing, such as a `set` under a field that is not
  there, an `append` to a list that is not there or a `remove` past a list's
  end, cannot be applied, as an operation the SDK refuses cannot. The value
  then fails closed at the node with a `refineError` issue and a
  `schema_mutation_error` diagnostic, and a view keeps the node as it is. The
  SDK applies a variable's operations that reach nothing as if they did, which
  stays so. Lint refuses such a mutation, so only a datafile lint never
  checked holds one.
- A handle outside a view describes a schema with the mutations whose
  conditions read no input, `*` and those that read only the context, answered
  in the schema's evaluation with the instance's context, so a rollout's or a
  country's rules show without an input. A mutation whose conditions read the
  input applies only in a view. The build applies the `*` mutations it can to
  the rules, and leaves one that goes on past a reference, with every one
  after it.
- An annotation's `default` can be read the same way on a field that is no
  object, and an entry's `params` too. Without a value, each is left out.
- A delivered node whose keys, or whose `format`, this release does not read
  carries a rule from a newer one, so it fails every value closed with a
  `refineError` issue. So does a source, or an `ifMissing`, it does not know, a
  lookup's table and key included, whatever its `ifMissing` says, a map in a
  keyword that reads nothing, anything but a list in `required`, `oneOf`,
  `mutations`, `issues` or an entry of `dependentRequired`, and a value of
  `excluded`, `blank` or `trim` not named here. Keys under `annotations` and
  `messages` are never rules. So does a node whose mutations' or issue
  entries' conditions hold a construct the SDK does not read, such as an
  operator or a key from a newer release, since such conditions would not
  match and a rule that tightens what the node accepts would let through what
  it refuses. Its diagnostic is `schema_keyword_unsupported` with `keyword:
"conditions"` and the construct in words. The SDK's module API says which
  construct, through `findUnsupportedCondition`.
- What a handle or a view answered is kept while the datafile, the context,
  the sticky values and the modules stay as they are. The SDK's module API
  counts their changes, through `getGeneration`, and counts one before any
  listener hears of it. So a listener for `datafile_set`, `context_set` or a
  sticky event that the application registered before the package was created
  reads the new rules from a handle it holds, as one registered later does.
- A schema that fails values closed says why with an `error` diagnostic, once
  per datafile revision: a pattern that does not compile
  (`schema_pattern_unsupported`), a keyword or format it does not read
  (`schema_keyword_unsupported`), a limit with no value or one it cannot use
  (`schema_read_missing`, `schema_read_invalid`), a mutation that cannot be applied
  (`schema_mutation_error`), references nested too deep
  (`schema_reference_depth`), and a check in code or an option source's
  lookup that throws or rejects (`schema_check_error`). The last carries
  `originalError`, and `details` with `schemaKey`, `check`, the check's key,
  and `path`, the check's path as written. A check that rejects because its
  validation was aborted reports nothing.
- A schema the datafile lacks is a `warn` diagnostic, `schema_not_found`, once
  per key and datafile revision. A field that a schema in the datafile lacks
  reports none, only its `schemaNotFound` issue.
- The application's message translator runs last, once mutations have named
  the issues whose rules they set or changed, so it sees `mutation`. An error
  the application's own code throws while wording an issue, a message function
  of the form's or the application's or the translator, reaches whoever
  validates, thrown or as a rejection, for a rule's issue and a check's alike.
  It never becomes an issue or a `schema_check_error`, since no rule and no
  check failed.
- An issue in JSON is `path`, `code`, `message`, `params` and `schema`, with
  `mutation` where one set the rule, the same in every SDK, so a server can
  return the issues it found and any client can place them. `path` is a list
  of keys as text and indexes as numbers, empty for the whole value, `code` is
  the keyword that failed, and `params` holds JSON values only. A server's own
  findings take the same shape with codes of their own, which helpers that
  place issues accept.
- `reads` are the fields, relative to a node, that its rules read beside the
  one they judge: those its mutations' and issues' conditions name, those a
  lookup's key names, and those that bring others through `dependentRequired`,
  in what the node holds and in what its mutations write, whether they match
  now or not. On the schema's handle, a field that a check in code or an option
  source names in its `reads` is one too, whether the source looks values up or
  only searches.
- `dependents` of a field are those to validate again when it changes. A form
  that validates them, and the field itself, is left with no issue that is
  wrong. Every rule below counts whether its conditions match now or not, and
  counts what a mutation writes as what the schema lists: a field or a group it
  adds, whole or inside another, and a variant it puts among a `oneOf`'s, in
  place of one or beside them, with that variant's own fields.
  - The fields a mutation that reads it changes, and every field a list of
    `required` or `dependentRequired` can hold when a mutation sets or removes
    it.
  - The fields that look their value up by it, that it brings through
    `dependentRequired`, or that the variants it tells apart hold.
  - Where an entry that reads it reports, its `params` included.
  - Where an entry reports that waits for it. An entry waits while a field it
    reads, or the one it reports at, is malformed. So it follows whatever is
    listed above for those fields and for what is inside them. It follows what
    is listed for a field around one of them only where that field's own rules
    change, since a group that is merely asked for changes nothing inside it.
  - What another field's dependents are, where it decides whether that one is
    excluded, since rules read an excluded field as absent. So are the
    dependents of what is inside that field, and of each object that holds it,
    which can be left empty.
  - The dependents of an object it only asks for, since an empty object is there
    once it is asked for, and the fields that object requires, by its own
    `required` or a mutation's, since an empty one then asks for them. This and
    the rule above go on through as many fields as decide about one another.
  - The fields of an optional object it is inside, at any depth, since it
    decides whether the object holds a value and so whether they are asked for.
    Those are the names in the object's `properties` and `required`, and those a
    mutation requires in it. Not for an object its parent always requires: the
    parent's own `required` names it, it cannot be null, and no mutation writes
    the parent's `required` or the parent as a whole. Objects inside a required
    one still follow from any optional object around them.
  - What holds it and tells of what is inside: a list with `uniqueItems`, a
    `oneOf` that nothing tells apart (one shape beside `null` is no choice), and
    a field an entry reports at.
- `dependents(path)` compares paths by step, and gives each field once, in this
  order. A path the schema lacks has none.
  1. What reads the path itself, bar the path.
  2. What reads around it, for each prefix of the path, the nearest first and
     never the empty one. So a mutation that asks whether `other` exists is a
     dependent of `other.city`.
  3. What reads a field inside the path, since a change to a group or a list
     changes everything inside it. Groups 2 and 3 leave out what is at or inside
     the path, which validating it covers.
  4. On the schema's handle, the fields of option sources and then of checks in
     code, each named as the check names it, bar those at or inside the path. A
     check is listed where one of its `reads`, or its own field, leads to, around
     or inside the path (its own only from inside), with `[]` as every index and
     `*` as every key. It is also listed where it waits for a field listed so
     far, as an entry does. So a check that reads `lines` is a dependent of
     `lines.0.qty`, and a unique email that reads its own field across rows makes
     `invites[].email` a dependent of each row's email and of `invites.0`. Asked
     for `invites[].email`, it still lists it, since that names the other rows.
- Indexes of the path, and keys of an open object, are placed in the dependents
  of groups 1 to 3 where the two paths are alike up to them: `items.2.room` gives
  `items.2.price`, and `labels.nl.text`, read as `labels.*.text`, gives
  `labels.nl.note`. The order inside a group is the SDK's own where its maps keep
  no order.
- A reference that comes back to a schema already being followed, at the same
  place in the value, fails closed at once, with `refineError` and the
  `schema_reference_depth` diagnostic, so branches that each lead back cannot
  multiply. A reference back to its schema deeper in the value is a tree, which
  validates.
- Text compares by code points, never by how it would be shown, in choices,
  constants, repeats and keys alike, so `é` and `e` with a combining accent
  differ.
- No schema or value a datafile can hold runs a walk without end or out of
  stack. A field's path that leads through a nullable branch back to where it
  started names no field, a `oneOf` that is a branch of itself has no variants,
  and two values more than 1,024 levels deep are the same to `uniqueItems`.
  Lint refuses each of these schemas, and a hostile value fails another rule.
- A field's path reads a step of digits as an index when it is `0`, or at most
  nine digits without a leading zero, so every SDK holds it in a 32 bit
  integer. Any other step is a key, such as `01` or `1000000000`. A key in
  quotes in brackets is that key, whatever it holds: `labels["member.joined"]`,
  `labels["2024"]`, and with double quotes the text reads as a JSON string, so
  `\"` is a quote, while a backslash in single quotes escapes the character
  after it. Where no bracket follows the closing quote, the brackets hold the
  key with one quote taken off each end, as before.
- Every path an SDK writes is written one way: keys by dots, indexes by dots,
  `[]` for every item and `*` for every value, with a key a path would read
  otherwise quoted in brackets as a JSON string, `labels["member.joined"]`. A
  key is quoted when it is empty, is `*`, holds a dot or a bracket, or is
  digits that read as an index. So a handle's `path`, an issue's
  `params.field`, the keys of flattened issues and of a form action's errors,
  `reads`, `dependents`, `progress` and the keys of an object's constraints
  and options read back, through `field`, as the same field. Default messages
  name the path so written.
  `farIndexes` in `schemas-datafile.json` pins both. Where a language lets a
  handle's `field` take a number, a whole number from 0 to 999999999 is a
  row's index, the same handle as its digits give, and any other number is
  refused with an error, never read as the handle itself.
- An object whose annotations say `readOnly: true`, its own, beside a
  reference or from a mutation, makes every field inside it read only, as
  `excluded` reaches the fields inside an object: their handles' annotations
  say `readOnly: true`, whatever their own say.
- A `title` that is empty or all white space is no title, so it words nothing
  and is no part of params.
- A handle's `version` is text that changes whenever the same value could
  validate otherwise: with the schema's `hash`, and, when its keywords,
  defaults, entries' params or conditions read anything but the value, with a
  digest of what that reads answers in the handle's context. Each leaf of a
  condition that reads outside the value counts alone, and so does each
  attribute, variable or table a keyword, a default or a param reads, and the
  side a field is compared with. So a context change that changes none of
  them, such as a locale nothing reads, keeps the version, and the version
  holds no attribute's value in clear. Its text is opaque, so every SDK may
  write its own. A new datafile that keeps its revision, as tests often set,
  is a new datafile all the same: what the version digests is answered again,
  so a segment, a flag or a variable it changes changes the version, and what
  a handle describes follows. A handle's `subscribe`, where a package has
  one, calls back when its version changes, so it hears of a context or a
  sticky value its rules read as well as of a datafile.
- `reads` has the field that tells variants apart, whose `dependents` are every
  variant's fields.
- An issue names the last mutation that matched and set or changed its rule. One
  that adds a key to `required`, or takes one out, is named for that key alone,
  and the choice of a variant never names one. A missing field that tells
  variants apart names only a mutation that changes which branches there are,
  by writing the `oneOf` or one of its branches whole, never one that changes
  something inside a branch. The rule of a list of consts'
  `enum` issue is its `oneOf`, so a mutation that changes, adds or removes a
  branch is named.
- An issue's params carry the field's `title`. A list's item without a title of
  its own takes the list's, the nearest list's where lists nest, in a whole
  value and a field's handle alike, and for a rule, an entry and a check. A
  row's own fields keep their own, or none.
- An issue no message words has a default one, the same text in every SDK. Where
  the field has a `title`, and the issue is not at the schema's own root, it is
  in the form's words:
  `Amount must be at most 5.`
  It names no path and not what was found, which the params hold. A type is
  "text", "a whole number", "a number" or "yes or no", and an object, a list or
  a `oneOf` that does not fit "is not valid". A `const` of `true` is a box to
  tick, which "is required". Without a title it is for whoever wrote the code:
  `Value at "amount" must be at most 5 (got 9).`
  With no path it starts with "Value" alone. `schemas-datafile.json` has both.
- A handle's `fromFormData(data, { context })` reads names and texts in the
  order a browser posts them, each by the type of the field its name leads to,
  under the mutations that match in the context. It reads first with no input
  at the handle's own place, whatever a view holds there, so a body reads the
  same however it is reached, though around a field of a view the view's input
  stays. Where the schema has mutations or variants, it reads again under a
  view of what it read, with the same context, until a reading comes back that it has read
  before, which it answers with, ten readings in all at most, so the fields a
  mutation brings, such as a variant it appends, are read, and readings that
  go round end alike. Each reading finds a name's field as validating walks
  to it in the reading before, so a row and an open object's value are read
  under the mutations their own value brings, such as a gift line's message,
  with each row found by the place it has once its list is numbered from 0,
  and a field several variants share is read by the variant the value
  chooses, so a bank's account number `0042` stays text where a card's number
  would be a number.
  `forms` and `formsUnderMutations` in `schemas-datafile.json` pin it.
  - A name is a path as a handle's `field` takes one, `a.0.b` or `a[0].b`, and
    `a[]` adds an item. The same name given again adds an item to a list, and
    takes the place of the value before for any other field. A name the schema
    has no field for is left out.
  - Text for an `integer` is one when it is a sign and digits, white space
    around them aside, and a safe integer holds it. Text for a `number` is one
    when it is a decimal, with a point and an exponent as number inputs post
    them, and a double holds it. Any other text stays text, so `55.000` or
    `1e3` in an integer field and an ID of twenty digits fail rather than
    change. `on` and `true` are true and `false` is false. Any other text stays
    as it is.
  - A name with a `__proto__`, `prototype` or `constructor` step is left out,
    so no form reaches an object's prototype. A key a path would read
    otherwise is quoted in brackets, `labels["member.joined"]`, as `field`
    takes it.
  - An empty text leaves its field out, or makes it null where the field takes
    null and is no list. A file with no name and nothing in it, which a
    browser posts for a file input nobody used, is an empty text. An item of a
    list of values named by its index is a value, so an empty one is an empty
    string and keeps its place. The row of objects an empty text sits in, one
    that can be null too, is still there, as an empty object when all its
    texts were empty.
  - A list's rows come in index order and are numbered from 0, so a form that
    removed a row reads the rest in order, and a far index is one row. Each name
    looks its row up and never searches the list, nor copies what is kept for
    the rows before it, so reading a body takes time that grows with its length
    and no faster. Rows that
    `[]` or a name given again add come after them, in the order posted. Every
    row posted stays, so rows are never more than the names posted.
  - Last, a checkbox nobody ticked is false and a required list with nothing
    chosen is empty, at every depth, inside a required object nothing was sent
    for too. A checkbox is a field that renders as `boolean`: `type: boolean`,
    or a choice of one boolean, such as `const: true`. A choice of both `true`
    and `false` is a yes or no question, which renders as `select`, so one
    nobody answered stays missing, and its constraints say `required` where
    its object requires it. An optional object nothing was sent for stays
    absent, whatever it requires, as a form that never touched it leaves it,
    and a required one is never filled in inside itself, where a schema comes
    back to itself.
- A form action, where a package has one, takes what `fromFormData` takes, a
  raw body and pairs included, and hands them on as the form data they
  decode to. The issues its function answers with are worded as validation's
  are: their params carry the title of the field at their path, a list's item
  without one taking the nearest list's, their `{placeholders}` are filled
  from those params, and the translator words them last.
- Checks in code run after the rules, an option source's lookups first and
  then the refinements, each in the order given. A check runs only for a
  field the value's rules have now, under the mutations that match, so none
  runs for a field of a variant the context does not offer, as none runs
  behind a rule issue. A refinement passes with
  `true` and fails with `false` or `{ params }`, whose params join its issue's
  and fill its message, never over `refine` or `title`. The checks that reach
  one place run in that order and stop at the first that fails, waiting for one
  that answers later before the next starts, so a typo one finds is never sent
  to the API the next asks. Places run side by side, and each issue keeps the
  place its check and target give it. A validation whose signal has already
  aborted calls no check that can answer later and rejects with the signal's
  reason, while one whose checks all answer at once answers as ever. The
  params a check gives hold JSON values only: text, numbers that are finite,
  booleans, null, and lists and objects of them. Any other value, such as a
  date, a function or `undefined`, fails the check closed as a check that
  throws does, with `refineError` and `schema_check_error`, whose error names
  the param.
- A field's handle runs the checks at or inside it. Outside a view taken at
  the schema's root it runs a check with `reads` only when every read lies
  inside what the handle holds: the read starts with the handle's steps, each
  the same, a key with the same key, an index with the same index and `[]` with
  `[]`. A read of `[]` against a handle at an index names the other rows, so it
  lies outside. The reads it runs are relative to the handle, as the check's
  path is, since the issues it matches them against are. A check with a read
  outside is left out, since it may need fields the handle cannot see. In a view
  from the root every check runs and nothing changes.
- A handle's methods refuse options they do not take, such as a context
  passed where `{ context }` belongs, with an error naming the shape they take,
  since ignoring a key could turn a server's rules off without a word. Where a
  language types its options, the compiler refuses them instead. The
  instance's own `validate`, `isValid` and `parse` by a schema's key take the
  same options as a handle's, `{ context, signal }`, and refuse others alike.
- A handle's `startingValues(saved)` is what a form starts with. A field takes
  its saved value, or its `default` where the saved object lacks the key. Saved
  as null it is left out, and never takes its default. An object is read field
  by field and a list row by row, each row under its own index. A key the object
  does not allow is left out, at every depth, and an object nothing was found
  for and nothing was saved for is left out too, except the handle's own value,
  which is then empty. An object the object around it does not require, and
  nothing was saved for, is left out even where defaults inside it would fill
  it, so an optional group starts only from a saved record. One saved with no
  value at all, such as `{}` or only blank text where its fields say
  `blank: absent`, as a form keeps a group nobody opened, is one nothing was
  saved for, as validating reads it as absent, so a restored draft validates
  as it did. Exclusion plays no part here: the value of an excluded field, or
  of a variant's field the value has not chosen, is a value, so an object that
  holds only such values starts from them. Anything saved that is not an object or a list where the
  schema says so is kept as it is. An excluded field starts with its value like
  any other, for when it applies, and one that only other variants have is left
  out. A schema that comes back to itself where nothing is saved starts no
  deeper than once, and what a default holds of it is left as written. A default is read with the mutations that
  match, so it is read again under the values it gave until it gives the same,
  ten times in all at most. What comes back shares nothing with the datafile. A
  schema the datafile lacks gives an empty object. A record that is null is no
  record, so the form starts from the defaults.
- Validation promises no order of issues. `orderIssues` puts them in the order
  of the form: those about the whole value first, then by each object's
  fields in their order, depth first, rows by index, keys the schema does not
  describe last, and issues at one place in the order they came.

## SDK implementation sequence

Migrate in this order so each stage has a testable boundary:

1. Preserve all baseline `sdk-v3.json` behaviour and diagnostics.
2. Add unified conditions, legacy input normalization, compiled variable paths,
   `overrideProgram`, operations and jump fields.
3. Implement shared logical group matching and mixed cycle detection.
4. Implement required variable getters without leaking outer defaults.
5. Implement immutable typed path traversal and all mutation operations.
6. Execute forward only accumulation and publish only the final result.
7. Extend dependency collection, hashes, filtered builds and datafile update
   invalidation to mixed feature and variable edges.
8. Align sticky ownership, children, modules, diagnostics and close behaviour.
9. Run stateless fixtures twice and then the ordered stateful fixture.
10. Add native ownership, concurrency, packaging and provider tests which JSON
    cannot represent.

Do not restore removed aliases merely to make an old private checkpoint pass.
This implementation sequence is not the application deployment order. Consumers
first prepare their authoring with the latest compatible v3 CLI, including the
Group conversion and datafile replacement prerequisites above, then deploy
compatible v4 SDKs while still consuming the prepared v3 datafiles. Only then
upgrade the project CLI and publish schema 4 datafiles. V3 SDKs accept their
version string but do not match their conditions rules. Upgrade every consumer,
including cached and bundled datafiles, first. Once schema 4 is published,
rolling back to v3 SDKs is not supported.

## Fixture implementation contract

For each `sdk-v4-cases.json` case:

1. Create a fresh instance from the complete case datafile and options.
2. Evaluate global variable `subject` with the case context through the ordinary
   getter and detailed evaluator.
3. Repeat both evaluations on the same instance.
4. Compare every supplied `expected` field without requiring unspecified fields
   to be absent.
5. Verify the datafile, defaults and operands were not modified.
6. Close the instance and verify language specific cleanup.

Malformed cases require failure. A decoder rejection is acceptable in a
strongly typed SDK when documented, but silent fallback, a successful partial
value or skipping an enum impossible case is not acceptable.

For `sdk-stateful.json`, create the named root once per case, apply operations in
order and compare events and getter results after each operation. A `spawn`
operation creates a named child for subsequent operations. Reject an unknown
action, target, kind or schema version before mutating state.

Passing JSON fixtures does not replace native tests for module callback order,
concurrent readers and writers, child cleanup, diagnostic isolation, package
contents, provider ownership or platform compatibility.
