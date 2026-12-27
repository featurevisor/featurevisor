# Querying a project

When the user asks **about** a project ("what is enabled?", "who uses this segment?", "why is this off for me?"), use the CLI rather than reading YAML. Its `--json` output is authoritative and parseable. Option details are in [cli.md](cli.md).

## Why does this context get this value?

The most common question. Do not reason from the YAML by hand:

```bash
npx featurevisor evaluate \
  --feature=checkout \
  --context='{"userId":"9b30","country":"de"}' \
  --explain
```

Read the explanation in this order:

1. **Which step decided**: a sticky value, a force entry, unmet root conditions (`conditions_unmet`), a rule (`rule`, `allocated`), or `no_match`. `no_match` means either that no rule's conditions matched, or that a rule matched but the bucket is above its percentage. The probes and the bucket tell which.
2. **The probes**: each condition leaf with its actual value and pass or fail. A failing leaf on a rule that should have matched is usually a context problem: a missing attribute, a different spelling or casing, or a value of the wrong type.
3. **The bucket**: `Bucket: 67208 / 100000` means 67.208. A rule at 25% excludes it. The bucket depends only on the feature key and the `bucketBy` values, so the same user always lands in the same place.

For a global variable, pass `--variable` instead. The explanation names the matched override, its nested path, and for accumulating overrides every matched step and the operations applied. For a composition, it lists each member's source and final value.

`evaluate` also warns when the context does not fit the declared attributes, which catches values such as `"NL"` against a lowercase pattern or a date without a timezone.

**When an application disagrees with the CLI**, the definitions are rarely the cause. Compare, in this order:

1. The datafile revision the application loaded (`f.getRevision()`) with the latest deployment. Applications refresh on their own schedule, and a cache in front of the datafiles can serve an older copy for its lifetime.
2. The target and environment of the datafile it loaded. A feature missing from that datafile evaluates as disabled with `feature_not_found`.
3. The exact context it passed, including attribute names and types.
4. Sticky values set in the application, which win over the datafile.

## A question across the project, as one table

When the answer is a table over many definitions, contexts or environments, one FQL query gives it in one call, with the counting, grouping, sorting and side by side comparison that `list` filters lack. Read [catalog-query.md](catalog-query.md) before writing one, then run it:

```bash
npx featurevisor query "FROM features WHERE differs ENVIRONMENT * SELECT feature(key) PIVOT BY ENVIRONMENT" --json --pretty
```

| Question                                     | FQL                                                                                                                                |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| What is rolling out, and how far?            | `FROM features WHERE share > 0 and share < 100 SELECT key, owner, rollout(feature(key)) AS share ORDER BY share DESC`              |
| Where do environments differ?                | `FROM features WHERE differs ENVIRONMENT * SELECT feature(key) PIVOT BY ENVIRONMENT`                                               |
| What is fully on in staging but not live?    | `FROM features WHERE rollout(feature(key, 'staging')) = 100 and rollout(feature(key, 'production')) < 100 SELECT key, owner`       |
| What does one user get, and why?             | `FROM features CONTEXT { userId: 'user-1', country: 'de' } SELECT key, feature(key), feature(key).variation, reason(feature(key))` |
| What do several users get, side by side?     | `FROM features FOR EACH [{ userId: 'user-1' }, { userId: 'user-2' }] SELECT feature(key) PIVOT BY CONTEXT`                         |
| Who gets this feature, by every audience?    | `FROM features WHERE key = 'checkout' FOR EACH * ENVIRONMENT * SELECT feature(key) PIVOT BY ENVIRONMENT`                           |
| How many does each team own?                 | `FROM features, variables SELECT owner, count() GROUP BY owner`                                                                    |
| What lacks an owner, a description or tests? | `FROM features, variables WHERE owner notExists or description notExists or not tested SELECT kind, key, owner`                    |
| Which deadlines are due?                     | `FROM features, variables, segments WHERE deadlineStatus in ['overdue', 'today'] SELECT kind, key, owner, deadlineType, deadline`  |
| What was introduced lately, and by whom?     | `FROM features, variables, segments, attributes SELECT kind, key, createdBy, created ORDER BY created DESC LIMIT 10`               |
| Which flags are candidates for cleanup?      | `FROM features WHERE variations empty and rollout(feature(key)) = 100 SELECT key, owner, updated ORDER BY updated`                 |

Adapt the keys, attributes and environments to the project, and read the answers from the output rather than predicting them. Each value in `--json` carries `why`, with the reason and the rule. Keep using `evaluate --explain` for every condition and bucket behind one answer, and `find-usage` for dependencies at any depth, since FQL's `segments`, `attributes` and `requires` are direct.

When the user should see the answer, give them a Catalog link to the query rather than pasting rows ([catalog-query.md](catalog-query.md#linking-to-a-report)): they can sort it, change it and copy it as Markdown. A question the team asks again belongs in `queries/` as a saved query, and one that should find nothing can fail CI with `npx featurevisor query --key=<key> --exit-code` ([catalog-query.md](catalog-query.md#saved-queries)).

## What is enabled where?

Without environments:

```bash
npx featurevisor list --features --enabled --json --pretty
npx featurevisor list --features --disabled --json --pretty
```

With environments configured:

```bash
npx featurevisor list --features --enabled-in=production --json --pretty
npx featurevisor list --features --enabled-in=staging --disabled-in=production --json --pretty
npx featurevisor list --features --not-defined-in=dev --json --pretty
```

The last is the "waiting to be released" report. These filters read rule percentages only: a feature with a 0% rule can still be on for a force entry, and a rule above 0% can still be off behind root conditions. For what everyone actually gets, every feature in every environment at once, evaluate instead:

```bash
npx featurevisor query "FROM features ENVIRONMENT * SELECT feature(key) PIVOT BY ENVIRONMENT"
```

## Experiments, variables and tests

```bash
npx featurevisor list --features --with-variations --json --pretty
npx featurevisor list --features --variation=treatment --json --pretty
npx featurevisor list --features --variable=paymentMethods --json --pretty
npx featurevisor list --features --without-tests --json --pretty
npx featurevisor test --uncovered
```

Filters combine with AND, so a multi part question is one call:

```bash
npx featurevisor list --features \
  --tag=web \
  --with-variations \
  --without-tests \
  --json --pretty
```

## What uses this, and what does it use?

```bash
npx featurevisor find-usage --segment=netherlands
npx featurevisor find-usage --attribute=country
npx featurevisor find-usage --feature=checkout
npx featurevisor find-usage --variable=supportEmail
```

Run these before renaming, archiving or deleting. `--feature` lists features and global variables that reference it in conditions or compositions. `--variable` shows both directions: its dependencies and what references it. Add `--authors` to see who last touched each file. Application code is not part of the project, so search it separately for SDK calls.

## What is unused or duplicated?

```bash
npx featurevisor find-usage --unused-segments
npx featurevisor find-usage --unused-attributes
npx featurevisor find-duplicate-segments
```

## Which flags are stale?

Candidates are features at an unconditional 100% with no variations:

```bash
npx featurevisor list --features --enabled --without-variations --json --pretty
npx featurevisor list --features --enabled-in=production --without-variations --json --pretty
```

The first is for projects without environments, the second for projects with them. `FROM features WHERE variations empty and rollout(feature(key)) = 100 SELECT key, owner, updated ORDER BY updated` finds the same candidates through evaluation, oldest change first.

Confirm every environment's last rule is `conditions: '*'` at 100, check age in Git, then follow the [cleanup recipe](recipes.md#cleaning-up-stale-flags).

## Will this rollout split as intended?

```bash
npx featurevisor assess-distribution \
  --feature=checkout \
  --context='{"country":"de"}' \
  --populate-uuid=userId \
  --n=10000
```

Generates users and reports the share enabled and the share per variation. Use a context outside any 100% rule to see the rollout percentage itself.

## What changed?

```bash
npx featurevisor diff
npx featurevisor diff --from=main --to=HEAD
```

Definition changes in words: rollout percentages, added or removed rules and overrides, changed values, renames, and `!` hints for changes that move users. Use it for "what does this branch change?" and to summarize your own edits.

## What does the project contain?

```bash
npx featurevisor info
npx featurevisor config --json --pretty
npx featurevisor list --targets --json
npx featurevisor build --print --pretty --feature=checkout
```

`build --print` shows the compiled datafile content, here for one feature, which answers "what exactly ships for X?".

## Browse it: the Catalog

For exploring rather than querying, or for sharing with people who do not read YAML, offer the Catalog: a read-only UI of every feature, segment, attribute, global variable, target and test, with relationships, rules, variables, test coverage and Git history.

```bash
npx featurevisor catalog
```

It serves `http://127.0.0.1:3000` in watch mode, reloading on every saved change. That makes it a live review surface while you author:

1. Start it once as a background process. It is local and read-only.
2. Open the URL in your browser tool if you have one, otherwise give it to the user.
3. Every edit you save appears there, so the user reviews changes visually instead of reading YAML diffs.

Start `npx featurevisor editor` instead when the user wants to change definitions there as well ([cli.md](cli.md#editor)).

The Catalog's sidebar also links its **Query** page, in beta, which answers questions across the whole project as tables written in FQL: rollouts in progress, what differs between environments, what one person or several get, who owns what, and more. A query lives in its link, so you can hand the user a link to the answer. Read [catalog-query.md](catalog-query.md) before writing FQL.

Its search accepts qualifiers such as `tag:web`, `target:web`, `in:production`, `with:variations`, `variable:colour`, `without:tests` and `archived:false`. `uses:netherlands` finds what depends on `netherlands`, directly or not, and `usedby:chatFileUpload` finds what `chatFileUpload` depends on. A schema's page shows its fields with their titles, choices and messages, the targets that deliver it, its mutations by environment and its issues on tabs of their own, and its specs. `npx featurevisor catalog export` builds a static site for hosting, and `--test-report=<file>` shows results from `npx featurevisor test --json` output saved to a file.

When the person asking prefers the Catalog to the CLI, point them to where each answer lives ([Catalog docs](https://featurevisor.com/docs/catalog/#questions-it-answers)):

| Question                              | In the Catalog                                    |
| ------------------------------------- | ------------------------------------------------- |
| Who gets this feature?                | its Rules tab                                     |
| What changes if this segment changes? | its Usage tab                                     |
| Who changed this, and when?           | its History tab                                   |
| Is it tested?                         | its Tests tab, or `without:tests` in a list       |
| How do I suggest a change?            | Propose change, which opens the Git host's editor |
| Several questions as one table        | the Query page                                    |
