# Validating application data

Full docs: <https://featurevisor.com/docs/schemas/>, with the Schemas sections of the [JavaScript SDK](https://featurevisor.com/docs/sdks/javascript/#schemas) and [React](https://featurevisor.com/docs/react/#schemas) pages, and two guides told start to finish: [Validating data](https://featurevisor.com/docs/use-cases/validating-data/), an order service, and [Rendering forms](https://featurevisor.com/docs/use-cases/rendering-forms/), a sign up form in plain React, React Hook Form and TanStack Form

`@featurevisor/schemas` validates data in an application against schemas the project delivers in its datafiles, so rules such as how long a display name may be, or which countries checkout accepts, change on the product's schedule without a deploy. Each schema is a [Standard Schema](https://standardschema.dev), so it plugs into tRPC, Hono, React Hook Form, TanStack Form and other libraries that accept one. Handles also give forms titles, fields in order, choices with labels and HTML attributes.

The package is experimental: its API may change in a minor release. Say so when proposing it. The YAML of a schema, an issue's shape, codes and params, diagnostic codes and the Standard Schema behaviour change only in a major one, apart from `excluded`, `blank`, `trim`, limits that are read, objects told apart by one field and changes to one use of a schema.

## When to use it

| Need                                                                | Use                                                                         |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| A value that configures the product, read with a getter             | a feature or global variable ([variables-schemas.md](variables-schemas.md)) |
| Rules for data a user or a client sends, checked in the application | a delivered schema and this package                                         |
| A shape both share                                                  | one schema file, which variables reference as long as it never varies       |

Start from [templates/schema-form.yml](../templates/schema-form.yml).

## Deliver a schema

Nothing is delivered unless a target opts in. Give the schema tags from the configuration's `tags`, or name it in a target:

```yaml
# targets/web.yml
description: Web app

tag: web

includeSchemas:
  - couponCode

excludeSchemas:
  - legacyAddress
```

- A target selecting by `tag` or `tags` delivers every schema whose tags match. `includeSchemas` adds schemas whatever their tags, and `excludeSchemas` leaves them out, winning over both. Patterns take `*`.
- A target with no selectors, or with only feature or variable selectors, delivers no schemas.
- A delivered schema brings every schema it references with `schema`, at any depth.
- `includeAnnotations: false` leaves annotations out, all but `readOnly` and `order`, for a backend that renders nothing. A server reads those two: `readOnly` for the fields it keeps as they were, `order` to list issues.
- A target with `schemaVersion: "2"` cannot deliver schemas. Lint says so.
- Every `pattern` compiles with JavaScript's `u` flag, so write `[a-z_]` rather than `[a-z\_]`. In a delivered schema it must also keep to what every SDK reads alike: no lookaround, no named, noncapturing, atomic or inline mode groups (write `(NL|DE)`, never `(?:NL|DE)`), no backreferences, possessive quantifiers or word boundaries, no Unicode properties, no `\u`, `\c` or `\0` escapes, no `[]` or `[^]`, and no characters beyond U+FFFF, such as emoji. Lint fails `unportable_regex` for these.
- Delivered patterns are checked for backtracking more strictly than attribute conditions, since applications test untrusted input against them: a nested quantifier under an unbounded repeat, such as `^(a+)+$` or `^(a{1,3})+$`, and alternatives that overlap, such as `^(a|b|ab)*c$`, fail with `regex_backtracking`, naming the targets that deliver them. A pattern in `matches` on an `input` leaf is checked the same way, and `input` leaves get the `regexFlags` and value checks attribute leaves get.
- Lint warns with `rule_without_effect` when a rule does nothing, such as `minLength` on an integer, an `enum` beside a `const` or a `type` beside `schema`, and fails a schema nothing passes, such as one that requires itself, two `oneOf` branches that take the same values or an empty `enum`.
- A schema can reference itself only under `properties`, `items` or `additionalProperties`. Lint rejects a reference back to its own schema at the same value, such as in a `oneOf` branch, with `schema_reference_loop`. A value can nest such a schema at most 128 references deep, a nesting limit: a deeper value fails with `refineError`, and the SDK reports `schema_reference_depth`.
- **Reserved names.** Lint rejects with `reserved_name`, in field names at any depth, schema keys and the keys of mutations and `issues` entries, every name JavaScript objects inherit (`__proto__`, `constructor`, `prototype`, `toString`, `valueOf`, `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`, `toLocaleString`, `__defineGetter__`, `__defineSetter__`, `__lookupGetter__`, `__lookupSetter__`, the list attributes use), since they would behave differently across SDKs, and names no path can address: empty, containing `.`, `[`, `]` or `*`, or digits only, such as `2024`.
- **`required`** applies with or without `properties`, so an object with only `additionalProperties` can require keys. In a closed object, lint checks that each name `required` lists is one of `properties`, so `required: [emial]` fails.

## Validate

```ts
import { createFeaturevisor } from '@featurevisor/sdk'
import { createSchemas } from '@featurevisor/schemas'

const f = createFeaturevisor({ datafile })
const s = createSchemas(f)

const result = s.validate('signUp', input)

if (result.issues) {
  // show result.issues beside the fields
}
```

- Name the instance `s`, as the SDK instance is `f`.
- **Create it once**, in the file that creates `f`, with its `messages` and `translate`. Everywhere else, `f.getExtension('schemas')` finds it, or gives `undefined` where none was created, and so do the React hooks. A second one leaves the first in place, and the SDK warns with `duplicate_extension` once somebody asks. Give a second one `register: false`, or `register: true` to the one others should find.
- **On a server**, ask the request's child: `f.spawn({ userId }).getExtension('schemas')` has the same options and answers with the child's context and sticky values. It compiles no schema again. `createSchemas(child, options)` gives one request options of its own.
- `validate` returns `{ value }`, what was checked, or `{ issues }`. The value is the input itself unless the schema leaves out or trims part of it, as [What people enter](#what-people-enter) says, and the input never changes. It never coerces, fills defaults or strips keys the schema allows. `isValid` returns a boolean. `parse` returns that value or throws a `SchemaError`, whose `flattened` holds the issues by field.
- Each takes a context as a third argument, merged over the instance's, for conditions, checks in code and messages.
- Every call reads the datafile the SDK has now, so a new datafile takes effect at the next validation.
- A key the datafile lacks fails closed with one `schemaNotFound` issue and a `schema_not_found` diagnostic, so a target that forgot a schema is noticed. `useSchema` in React reports it too, for a form that waits for the schema's `hash` and so never validates. Other failures fail closed too, with a diagnostic on the SDK instance: `schema_pattern_unsupported`, `schema_mutation_error`, `schema_reference_depth`, and `schema_check_error` for a check or lookup that throws.
- An issue has `message`, `path`, `code` (the keyword that failed, such as `minLength`), `params` and `schema`. `flattenIssues(issues)` groups messages by field.

## Handles

`s.get(key)` gives a stable handle that reads the current datafile whenever it is used, so hand it to a library once. Its members:

- `validate`, `isValid`, `parse`, and `["~standard"]` for libraries
- `field(path)` for one field, such as `field('address.city')` or `field('items[].name')`. A field's handle validated with `undefined` reads the field as absent: it passes unless the enclosing object requires the field, and then reports `required`, so form libraries' field validators work
- `fields`, an object's fields in its `order`, each with `name` and `path`
- `annotations`, `constraints` (HTML attributes such as `required` and `maxLength`, and a field's own match its entry in its object's), `options` and `option(value)` for choices, and `renderAs`, such as `text`, `select` or `multiselect`
- `fromFormData(data)`, which reads `FormData`, `URLSearchParams`, a raw urlencoded body or `[name, value]` pairs by the schema's types, and throws a `TypeError` for anything else, such as a plain object
- `subscribe(listener)`, called when a new datafile changes the schema. A schema's `hash` covers the schemas it references and the segments, flags and global variables its conditions read, so a datafile that changes any of them counts
- `withInput(input, { context })`, the same handle with an input, such as the values typed so far, and `reads`, the fields its conditions read (below)
- `search(query)` and `lookup(value)` for choices only the application can answer for ([below](#options-from-the-application))

## Annotations and choices

Annotations carry what a form needs beside the rules. Validation never reads them.

```yaml
annotationsSchema:
  schema: formAnnotations

properties:
  country:
    type: string
    enum: [GB, NL]
    optionSchema:
      schema: countryOption
    annotations:
      title: Country
      input: select
      options:
        GB: { title: United Kingdom, flag: gb }
        NL: { title: Netherlands, flag: nl }

annotations:
  title: Create your account
  order: [email, country]
```

- **Five are built in**, with or without a vocabulary: `title` (also in every issue's `params.title`), `default` (the value a form starts the field with, which must pass the field's rules as written and with each mutation applied, which a mutation can change, and which validation never fills in), `examples` (each must pass the field's rules), `order` (an object's own field names, each once) and `options` (beside an `enum`, keyed by its values).
- **`order`** lists an object's fields for `fields`, and fields it leaves out come after it in name order, by Unicode code point, the same in every SDK. Every object has its own: a nested object, a referenced schema wherever it is used, and an array's rows with `order` in `items`. An `order` beside a reference orders that use alone, and stays whatever the referenced schema's mutations do. A mutation can replace `annotations.order`, such as a Dutch address asking for the postcode first, and `withInput(values).fields` follows it. A target with `includeAnnotations: false` still delivers `order`.
- **`annotationsSchema`** at the root names the project's own annotations, such as `placeholder` or `help`. **`optionSchema`** beside a list of choices names what each of them carries, such as `flag`. Each is one object schema, inline or by key, closed unless it says `additionalProperties: true`, and never in a datafile. Neither may declare a built in name, and `optionSchema` may not declare `value`.
- **`optionSchema` sits beside the choices**, on the node with the `enum` or the `oneOf` of consts, where `options` goes: in `items` for a multiple select, on the `enum` branch of a nullable list, and at the root only when the root is the list, as in `country.yml`. Nothing inherits it, so a list without one carries titles only, and its `required` asks only of its own choices. Lint rejects it anywhere else, a `schema` reference included, since a referenced list follows its own. Generated `SchemaVocabularies` list each list under `fields` by path (`plan`, `items[].size`), so `field("plan").option("pro")?.price` is typed.
- **`required`** in a vocabulary makes lint demand the name on every node a handle reaches, or on every choice. Nothing is required unless the vocabulary says so.
- **Choices** can also be a `oneOf` of `const` branches, each with its own `annotations`. A list whose choices carry fields of their own, such as countries with flags, makes a schema of its own that forms reference.
- **`description`** is for maintainers and never reaches a datafile. Help text for users is an annotation.
- **Lint** checks every name and value, and warns with `option_without_title` when only some of a field's choices have a title.

## Messages

- In the schema, `messages` beside an object's `properties` words its fields, keyed by field and then by issue code, and `messages` beside any node words its own issues. Templates fill params, such as `Use at least {minLength} characters` or `{title} is required`. Without a message, a field with a `title` words its own issues, such as `Email address is required.`, and one without a title names its path, such as `Value at "email" is required.`, so give every field people fill in a short title first and word only what needs more.
- In the application, `createSchemas(f, { messages, translate })` words every schema, and `translate` translates each issue. `s.get(key, { messages })` words one form.
- `translate: (issue, { context }) => ...` gets the context, so read the language from it, such as `context.locale`. A child then words issues in its person's language, and in React `f.setContext({ locale })` or a `FeaturevisorScope` with a `locale` words what is on screen again, asking no check in code again that does not read the context.
- Write text in English first. When the application translates, titles, choices' titles and messages can be keys its own translation system turns into text, so Featurevisor never holds translations. A project writes every message as text or every one as a key, never some of each: validation fills `{placeholders}` and hands a key to `translate` unchanged.
- An option source's `enum` issue names no list, so a wording that fills in `{options}` or `{titles}` is passed over for the next one, down to the default.
- A check in code's own message wins, then the form's, then the schema's, then the application's, then the English default.

## Rules between fields

A rule two fields must agree on, such as a password typed twice, goes in `issues` on the object that holds both. Each entry reports its issue when its conditions match, so conditions say when a value fails:

```yaml
issues:
  - key: passwordsDiffer
    conditions: input('confirmPassword') != input('password')
    path: confirmPassword
    message: The passwords do not match

  - key: dutchShippingCountry
    conditions: country == 'nl' and input('shippingCountry') != input('billingCountry')
    path: shippingCountry
    message: We ship Dutch orders to the billing country only
```

- **Some users only:** join their condition and the check with `and`, as `dutchShippingCountry` does. A user it does not match never gets the issue.
- **Nesting:** several checks for the same users can nest under one entry with their condition and no `message`, which only groups them: `issues: [{ key: dutchOrders, conditions: country == 'nl', issues: [...] }]`. A nested entry reports only when the entries around it match too.
- **Write the failure:** `!=` for `==`, `>` for `<=`, `not (...)` for a rule without an opposite, such as `not (input('end') after input('start'))`.
- **When entries run:** after the node's rules, and only when no issue of shape, such as a missing required field, a wrong type or text its `format` does not accept, sits at or inside the entry's `path` or a field its conditions read. An entry without a `path` waits for the whole node, as a check in code at the root does. A short password and a differing confirmation report both, a missing email leaves a password comparison running, and a `checkOut` that is not a timestamp reports `format` alone.
- **The issue** has `code: "refine"` and `params.refine`, the entry's key, so `messages` word it as `confirmPassword: { refine: ... }`. Without `path`, it belongs to the object.
- **Lint** checks each entry's key, unique across nested entries too, its conditions, paths, and a `message` or nested `issues`. An entry with a message must read at least one `input`, in its own conditions or those of the entries around it. `issues` goes on object nodes only, and a variable cannot use a schema with them.

## Checks in code

Rules only the application can answer, such as whether a username is free, go in `refine` on a handle. A check returns `true` when the value passes, where an entry in `issues` says when it fails:

```ts
const signUp = s.get('signUp', {
  refine: [
    {
      key: 'usernameAvailable',
      path: 'username',
      check: async (username, { signal }) => isFree(username, signal),
      message: 'That username is taken',
    },
  ],
})
```

A check gets the value at its path and `{ input, context, signal }`, and can return a promise, which makes the handle asynchronous. With [generated types](#typed-code), `input` and the value are typed by the schema.

- **`input`** is the whole value on the schema's handle, and the field's own value on a field's handle such as `signUp.field('displayName')`. A field's handle from a `withInput` view at the root gets the whole input, with the field's value in its place.
- **When it runs:** after the rules, held back only by issues at or inside its `path`, or in the fields its `reads` names. A check without a `path` waits for the whole value. So an order's coupon check runs even when an item's `sku` is wrong, unless `reads: ['items']` makes it wait for the items.
- **A check that throws** fails closed with `refineError`, and the SDK reports `schema_check_error` with the error, once per schema and check key for each datafile revision.

## Options from the application

Lists only the application can answer for, such as cities, go in `optionSources` on a handle, one source per field, with `search`, `lookup` or both:

```ts
const signUp = s.get('signUp', {
  optionSources: [
    {
      key: 'cities',
      path: 'city',
      reads: ['country'],
      search: (query, { input, signal }) => searchCities(input?.country, query, signal),
      lookup: (city, { input, signal }) => findCity(input.country, city, signal),
      message: 'Choose a city from the list',
    },
  ],
})

await signUp.withInput({ country: 'nl' }).field('city').search('ams')
await signUp.withInput({ country: 'nl' }).field('city').lookup('Utrecht')
```

- `search(query, info)` returns choices as `{ value, title, ...fields }` or values alone, and an object without a `value` rejects the search. A handle's `search` passes the values given to `withInput` as `input`, `undefined` without them, so guard a source that reads them. It is `undefined` itself on a field without a source that searches.
- `lookup(value, info)` returns the choice, `true`, or `undefined` for none. A handle's `lookup(value)` resolves the schema's own choice first, then the source's.
- Validation runs lookups as checks in code: after the rules, only for a value that is there, held back by `reads`. Not found reports `enum` with `params.optionSource`, worded `Value at "city" is not one of its choices.` by default, and a throw reports `refineError` with a `schema_check_error` diagnostic.
- A handle with a lookup validates asynchronously in its types. Sources that only search change nothing.
- On a server, give the same key a `lookup` against the database, so the issues match.
- `useSearch(field, query, { debounce, minLength })` in React waits for the pause, aborts a stale search, keeps the last options while the next search runs and searches again when a field the source `reads` changes. It takes an undefined query as an empty one. A fetching library can call `field.search` with its own `signal` instead.

## Rules per environment

A schema's root lists its `mutations` and `issues` once, for every environment. In a project with environments, either can be listed by environment instead, as a feature lists its rules:

```yaml
mutations:
  dev:
    - key: longerNames
      conditions: "*"
      mutate:
        properties.displayName.maxLength: 60
        properties.country.enum:append: DE

  staging:
    - key: longerNames
      conditions: "*"
      mutate:
        properties.displayName.maxLength: 60

  production: []
```

- `mutate` takes the notation of variable mutations ([variables-schemas.md](variables-schemas.md#mutations)). Each environment's datafile holds the schema with its own list, so applications validate against the same key everywhere.
- Mutations whose conditions are `"*"`, before any others, are applied when the datafile is built, so the datafile holds the changed rules, handles' `constraints` read them, and their issues name no mutation.
- Lists inherit as rules do, with `inheritEnvironments`, and `dev: []` lists none. A list at the root applies in every environment, so key it by environment only when environments should differ. Without environments, the root always lists them directly. A field's own mutations and issues are always lists, the same in every environment.
- The root's `issues` take the same two forms, so a new check between fields can reach staging before production.
- Lint checks each key is a configured environment and checks each list as any mutations or issues: every path reaches into the base, since a mutation creates no objects on the way, and the schema stays valid with each mutation and the whole list. Set a whole object to add one, such as `properties.taxId.messages: { pattern: ... }`.
- A variable cannot use a schema that varies, by environment or under conditions.
- Generated types come from the environment whose name starts with `prod`, or `generate-code --environment`.

## A schema per environment

When an environment needs a whole different version rather than a few changed rules, keep each version in its own file and name one for each environment with `embed`:

```yaml
# schemas/signUp.yml
description: The sign up form

tags:
  - web

embed:
  dev: signUp.v2
  staging: signUp.v1
  production: signUp.v1
```

- Building each environment's datafile copies the schema it names into `signUp`, as that environment has it, its lists by environment included. List a version's mutations and issues once, for every environment, so every environment that embeds it gets the same rules. Lint warns, with `schema_embed_varies`, when a version's lists by environment differ between environments that embed it. Applications validate against `signUp` everywhere, and `signUp.v1` and `signUp.v2` reach a datafile only when a target selects them or something delivered references them, so give versions no tags.
- Beside `embed` the root holds only `description`, `tags`, `metadata` and `promotable`. Rules, messages, annotations, mutations and issues all come from the schema it names.
- Entries inherit with `inheritEnvironments`, and every environment must end with a schema. A version cannot embed in turn, and its own references stay references, coming along where it is embedded.
- `embed` needs a project with environments and goes only at a schema file's root. For one schema everywhere, reference it with `schema: signUp.v1`.
- Another schema may reference `signUp`. It then reads each environment's version through that reference, and lint checks paths and values read through it against every version, saying in which environments one fails. To read a field only one version has, reference that version, such as `schema: signUp.v2`, rather than the root.
- Roll out one environment at a time by moving one line per change, then move the last version's rules into the root and delete the versions, which changes no datafile. Lint warns, with `schema_embed_order`, when a version is embedded in environments that are not one unbroken run of the configuration's order.
- A schema that embeds varies, so no variable may use it. Generated types and schema specs work as for mutations by environment: types from the `prod` environment, specs naming their `environment`.

## Rules under conditions

Any node can carry `mutations`, the root's a list for every environment, or listed by environment in a project with environments. Every one whose conditions match applies, in order, when a value is validated:

```yaml
mutations:
  - key: business
    conditions:
      input: accountType
      operator: equals
      value: business
    mutate:
      required:appendUnique: taxId

  - key: shipsAbroad
    conditions:
      input: shippingCountry
      operator: notEquals
      valueFrom:
        input: billingCountry
    mutate:
      required:appendUnique: customsDescription

  - key: payingAccounts
    conditions: payingAccounts
    mutate:
      properties.displayName.maxLength: 80
```

- Conditions take every leaf features take, so segments, flags and global variables mean the same in a schema. A feature leaf rolls a stricter rule out by percentage.
- **`input`** reads the value being validated, at a path relative to the node the mutation sits on, with dots into objects ([conditions.md](conditions.md#input-leaves)).
- **`valueFrom: { input: billingCountry }`** takes the other side of a comparison from another field. `value` is always a value, and a leaf takes one of the two. `matches` and `notMatches` never take their pattern from `valueFrom`.
- In a project with `conditionExpressions: true`, write `input('accountType') == 'business'`, or `input('shippingCountry') != input('billingCountry')` for two fields ([expressions.md](expressions.md)).
- `input` goes only in a schema's mutations and issues. `allowedConditions.schemas` limits the kinds there, `input` included ([conditions.md](conditions.md#allowed-condition-kinds)).
- A mutation can nest `mutations`, checked only once it matches and applied after its change, so a child can change what its parent adds. A parent with only `mutations` and no `mutate` groups its children under its conditions. Datafiles carry them flat, each child with its parent's conditions joined to its own.
- Keys are unique within a node, nested mutations included, and no mutation changes a node's `type`, `mutations` or `issues`, so each mutation and issue sits on the node whose fields its conditions read. A message for the `type` code, or a field named `type`, is not a node's `type`, so a mutation may write them. Lint checks the annotations a mutation writes against the file's vocabularies, as written ones are.
- **Rows of a list.** A mutation in an array's `items` checks each row on its own, its `input` reading that row's fields, and sees nothing past the row. One above the array changes every row alike, through `items` in its paths, such as `properties.invites.items.properties.email.pattern`.
- With the root's mutations listed by environment, an environment's list holds that environment's mutations, so one can start in dev and reach production a pull request later.
- The segments, flags and global variables a schema's conditions read come along into the datafile, as a feature's dependencies do.
- Lint checks each operator and value against the field it compares, as it does for attributes, so `input('age') startsWith 'x'` on an integer fails.
- An issue a mutation set the rule of names it in `issue.mutation`, such as `business` for a missing `taxId`.
- A mutation reaches annotations too, so `title`, `order` or a vocabulary's own names can change for some values or users, such as a notice beside a field. To show or leave out a field, use [`excluded`](#what-people-enter). Validation never reads them.
- A handle's `constraints`, `options`, `renderAs`, `annotations` and `fields` describe the base rules. `handle.withInput(values)` gives the same members for a form's values, with every matching mutation applied at each node for that node's part of the values, so `signUp.withInput(form.watch()).constraints.taxId.required` turns true once a business account is chosen. Its field handles validate as they would inside those values, checks and lookups that read other fields included, and the `issues` entries of the objects around a field about it, such as passwords that differ. A view's `constraints`, `options` and `annotations` follow context changes on the SDK instance, such as `f.setContext({ plan: 'paid' })`. `withInput(values, { context })` suits a server rendering for a request.
- `reads` lists the fields a handle's mutations and issues read, such as `["accountType", "address.country"]`, for a form to watch or validate again. A row's field reads as `invites[].admin`, for every row, where form libraries name each row by its index.
- Generated types are the base with whatever a mutation widens: an `enum` value a mutation adds joins the union, and a field a mutation requires or stops requiring is optional.

## What people enter

A schema reads a value before any rule, condition, check or option source sees it:

- **Empty is missing.** A field with empty text, only spaces, `null` or `NaN` counts as missing, so never turn `''` into `undefined` yourself. `0`, `false` and a list's items are values. `blank: value` on a field, such as a password, reads it as written, and so does a field whose rules list `null` or `''`. `schemaInput` in the configuration sets `blank` and `trim` for a project.
- **`trim: true`** on a string reads it without white space around it.
- **`excluded: true`** on a field in `properties`, beside a `schema` reference too, leaves it out: never required or checked, and missing to every other rule. A mutation includes it, with `properties.taxId.excluded: false`. Prefer it to a `hidden` annotation. An excluded field may stay in `required`. Lint refuses a mutation that undoes what it matched, such as one that excludes a field because it is there, or removes the variant its condition reads (`schema_exclusion_loop`), and warns of one nothing includes (`schema_field_never_applies`).
- **What to send or store** is what `validate` and `parse` return, and what a Standard Schema tool hands on: no excluded or empty field, text trimmed. Never store the body a request sent, since nothing checked an excluded field in it. `isValid` only answers, so use `parse` where you need the value. `formAction` passes the same to the action.
- **`payload`** on a `withInput` view is the same reading before validating, such as for a draft, or where a library submits its own copy of the values, as TanStack Form does.

A variable's value is linted as written, without any of this.

## Limits from elsewhere

A bound, a length, a count or an `enum` can read its value:

```yaml
properties:
  total:
    type: integer
    minimum:
      variable: minimumOrderTotal
  deposit:
    type: integer
    maximum:
      attribute: depositLimit
      ifMissing: skip
  documentKind:
    type: string
    enum:
      lookup:
        variable: documentKinds
      key:
        input: country
      ifMissing:
        value:
          - passport
```

- `variable` takes an optional `path`, and `feature` for a feature's variable. `lookup` names a `variable` or a literal `table`, and `key` an `input` or an `attribute`.
- `ifMissing` is `fail` by default, refusing every value with `refineError`, `skip` to wait, or `{ value: ... }`. Use `skip` or a value for a limit the application fetches late.
- Mutations apply in order and the last match sets the limit, so write caps that can overlap from the loosest to the strictest, each with its message in `properties.discount.messages`. Take choices away with `properties.shipping.enum:removeValue: express`, which overlaps in any order. Order says nothing about limits that are read, since a variable can change which is stricter, so give each of those an `issues` entry that compares the field with its `valueFrom`.
- `params` on an `issues` entry gives its message values, literal or read from an `attribute`, `variable` or `input`. An entry's `path` can be a list of fields, reporting at each.

## Objects told apart by one field

A `oneOf` of objects with a `const` of their own in one shared field validates by the branch the value names, so issues are about that branch alone. Fields beside the `oneOf` go with every branch, and a branch's own `mutations`, `issues` and lookups read them with its own, never another branch's. A missing choice reports `required` at that field and an unknown one `enum`. Handles offer the field as a choice, titled by each branch's `title`, and a view shows the fields of the branch chosen. Generated types are a union by it. `properties` beside branches that nothing tells apart fail lint.

## One use of a schema

A mutation's path can go on past a `schema` reference, such as `properties.guests.items.required:removeValue: birthDate`, and changes that use alone, after the referenced schema's own mutations. With `conditions: "*"` it always applies.

## Native SDKs

Only `@featurevisor/schemas` reads the sections above for now, with `exclusiveMinimum`, `exclusiveMaximum`, `multipleOf`, `dependentRequired` and the format `date`. A native SDK ignores most of them, so keep them out of the targets its applications load with `engines: { featurevisor: ">=4.21" }`, which lint then enforces.

## Forms, servers and React

- `formAction(handle, fn, { context, omit })` turns a handle into a server action that reads form data, validates it and answers with the issues by field, or runs `fn` with what was checked. The action takes `(previous, formData)`, as `useActionState` passes them, or `formData` alone, as a plain `<form action>` passes it. `initialFormState` is the state before the first submit, and `omit` keeps fields such as a password out of what a failed submit sends back.
- `fromFormData` reads `true` for `on` or `true` and `false` for `false`, other text staying text. Unchecked boxes read as `false`, and required lists with nothing chosen as `[]`, at every depth, inside objects no input names too, though an optional object is filled in only when that is all it requires. An entry whose index is not below the number of entries read is dropped, so one field cannot build a huge list.
- A tRPC or Hono router validates with the instance's context. Once rules read who is asking, such as a `plan`, validate in the handler with the request's child or context instead.
- `@featurevisor/schemas-react`, a package of its own, has `useSchema(key, options)`, which renders again when a new datafile changes the schema or what its conditions read, and when the context changes if its rules read it, `useValidation(handle, value, options)`, such as `useSchema`'s handle or a field's, which aborts the request of an older value through the check's `signal`, `useSearch(handle, query, { debounce, minLength })` for an option source's suggestions as `{ options, searching, error }`. They use the instance `createSchemas(f, options)` made for the `FeaturevisorProvider` above them, so there is no provider of their own, and without one they validate with the schemas' own words. Inside a `FeaturevisorScope` they validate with the scope's context ([sdk-react.md](sdk-react.md)).
- One `useSchema` handle with checks serves one stream of values, letting the latest validation win, so validate a batch with `useSchemas().get(key, options)`. `useSchemas()` is the instance itself and ignores `FeaturevisorScope`, so pass it `useScopeContext()` when the scope matters. The handle is a new object when the schema's rules, or the context they read, change, and the same one until then, so it works in an effect's dependencies, in `memo` and under the React Compiler. `hash` is `undefined` until the datafile has the schema, so render a form once it is there, or its defaults start empty.

## Rendering a form

- **One controlled component per field, for every library.** It takes `field`, `value`, `onChange`, `onBlur` and `error`. Pick the control by `renderAs`, with the project's `input` annotation for a text input's kind: a checkbox for `boolean` first, a select wherever `options` has any, `type="number"` with `step="any"` before the constraints, `type="date"` for `date`, text for the rest. Spread `constraints`, honour `annotations.readOnly`, and skip fields whose handle says `excluded`. Hand out what the schema expects: `event.target.value && event.target.valueAsNumber` for a number, the option's own `value` rather than its text for a choice, and an array for `constraints.multiple`.
- **Choices start empty.** Give a select a first option with an empty value, or the first choice is sent by accident. An empty input is `''`, which the schema reads as missing.
- **Starting values.** `schema.startingValues()` gives each field's `default`, with the mutations that match applied, and `schema.startingValues(record)` gives what a saved record holds of the schema's own fields, then the defaults for keys it lacks. `null` in the record starts empty. `schema.field('invites[]').startingValues()` is what a new row starts with. Never start a form from a whole record: a key the schema lacks, such as `id`, fails the form with no field to show it on.
- **Two handles.** Give the handle from `useSchema` to form libraries, and render from `schema.withInput(values)`, so mutations show and hide fields as people type. A handle from `withInput` is a new object on every call, so never give it to a resolver.
- **Plain React.** Keep the values in state. Submit to a `formAction` server action from `onSubmit`, with `event.preventDefault()` and `startTransition(() => action(formData))`, and keep `action={action}` for before the JavaScript loads. React resets a form after its own `action`, and a select goes back to its first choice even when it is controlled.
- **React Hook Form.** `useForm({ resolver: standardSchemaResolver(schema) })` from `@hookform/resolvers/standard-schema`, and `schema.withInput(useWatch({ control }))` for rendering. Join each field with `useController({ name: field.path, control, rules: { deps: schema.dependents(field.path) } })`, so a changed choice validates the fields that depend on it. `form.getValues()` and `form.getFieldState()` while rendering break under the React Compiler, which keeps what they first gave. A list's own issue is at `errors.invites.root` or `errors.invites`. `handleSubmit` gives your function what was checked, and takes a second function for a submit that fails.
- **TanStack Form.** `validationLogic: revalidateLogic()` with `validators: { onDynamic: schema }`, or `onDynamicAsync` for a handle with checks in code, since its synchronous slots reject an async validator. `useSelector(form.store, (state) => state.values)` gives the values to render with. Its `onSubmit` gets the form's own values, so send `schema.withInput(value).payload`. It names a row's field `invites[0].email`, where a handle's path is `invites.0.email`.
- **Validate again** in an effect that depends on the handle, since it is new whenever the schema's rules, or the context they read, change, such as a limit fetched after someone typed. Outside React, compare its `version`.
- **Progress and summaries.** `progress` gives the fields `required` now and those `missing`. `orderIssues(issues, handle)` sorts issues in the order people read the form, and takes a server's issues too.
- **Lists.** Render a row's fields from `list.field(String(index)).fields`, where `list` is the list's handle in the `withInput` view, so each row's own mutations show in its constraints.
- **Checked as people type.** `useValidation(schema.withInput(values).field('displayName'), value, { debounce })` runs checks in code and lookups after the pause, keeps each answer, and runs the schema's rules at once.

## Typed code

```bash
npx featurevisor generate-code --language typescript --out-dir src/featurevisor --target web --schemas --react
```

`--schemas` adds a typed `createSchemas`, and `getSchemas(f)` for `f.getExtension('schemas')` with the same types, so a wrong key, field path, annotation or choice is a type error, and `--react` adds typed hooks ([code-generation.md](code-generation.md)).

## Testing

Schema specs in `tests/schemas/<key>.spec.yml` validate values against the schema as each environment builds it, under a `context`, and name the issues they expect, down to the `mutation` that set a rule ([testing.md](testing.md#schema-specs)). Write them in the same change as the schema, a case where each mutation and issue entry applies and one where it does not.

## Changing a delivered schema

A delivered schema is a contract with every application that loads it, and it changes without them being deployed. Narrowing it, such as a lower `maxLength` or a new required key, only rejects more values. Widening it lets through values that code compiled against its old types may not expect. `npx featurevisor diff` warns when a change widens a delivered schema and names the targets: a new `enum` value, a mutation that allows more, in any environment, or an `issues` entry removed. A variable that a limit or an `issues` entry reads counts too, such as a cap raised from 10 to 20, and so does the project's `schemaInput`. So does a stricter schema that a `oneOf` elsewhere refers to, since a value that matched two branches, which is refused, can then match one. `--fail-on=widening` makes CI fail on any of it, and passing it proves no two versions equal: who a segment or a rollout reaches is not followed. Regenerate and release the applications' types before such a change. Changing annotations or choices widens nothing.

After changing a schema, run `npx featurevisor fmt` and `npx featurevisor lint`, and validate a representative value against the built datafile when the change matters to users.
