# @featurevisor/expressions

Parser, compiler, printer and formatter for condition expressions: Featurevisor `conditions` written as text, such as `plan == 'pro' and seats >= 5`, instead of YAML trees.

## Installation

```bash
npm install @featurevisor/expressions
```

## Usage

Compile an expression into the condition tree Featurevisor builds from, and print a tree back as an expression:

```ts
import { compile, print } from "@featurevisor/expressions";

const { conditions, errors } = compile("netherlands and plan in ['pro', 'enterprise']");
// conditions: ["netherlands", { attribute: "plan", operator: "in", value: ["pro", "enterprise"] }]
// errors: []

console.log(print(conditions));
// netherlands and plan in ['pro', 'enterprise']
```

`treeToExpression` writes a tree as an expression only where the expression builds exactly the same tree, and `formatExpression` lays an expression out one condition a line, as `featurevisor fmt` does. A list stays on its condition's line with up to `listItemsOnOneLine` items, 3 by default, while the line fits `listLineWidth`, 80 by default, and otherwise takes one item a line, keeping its comments above or beside their items.

After an operator, a read compiles to `valueFrom`, the other side of the comparison read from elsewhere: a bare name reads an attribute, as it does before an operator, and `variable('...')` and `feature('...').name` read a global or a feature's variable. `semver(...)` wraps a read as it wraps a version:

```ts
compile("shippingCountry != billingCountry", { root: false }).conditions;
// { attribute: "shippingCountry", operator: "notEquals", valueFrom: { attribute: "billingCountry" } }

compile("appVersion < semver(variable('minimumAppVersion'))", { root: false }).conditions;
// { attribute: "appVersion", operator: "semverLessThan", valueFrom: { variable: "minimumAppVersion" } }
```

Text is quoted, so `country == nl` compares with an attribute called `nl`. Featurevisor's lint, which knows every attribute, says to quote it. `getComparisonReads` lists what a compiled comparison reads on both sides, for tools that look inside conditions.

With `input: true`, every function reads `input('...')`, the value a schema validates, as a schema's mutations take it. Before an operator it is an `input` leaf, and after one it compiles to `valueFrom`, so two fields can be compared:

```ts
compile("input('password') == input('confirmPassword')", { input: true }).conditions;
// [{ input: "password", operator: "equals", valueFrom: { input: "confirmPassword" } }]
```

Without it, `input(...)` is an error that says where it goes.

Errors carry a code, a position and a hint:

```ts
compile("country = 'nl'").errors;
// [{ code: "expression_single_equals", message: "A single `=` does not compare.",
//    hint: "Use == to compare, such as country == ...", start: { line: 1, column: 9, ... }, ... }]
```

Projects opt in with `conditionExpressions: true` in `featurevisor.config.js`. The CLI reads expressions itself, so most projects never import this package directly.

## License

MIT © [Fahad Heylaal](https://fahad19.com)
