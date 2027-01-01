# Signals

Full docs: <https://featurevisor.com/docs/signals/>

`@featurevisor/signals` turns what an SDK instance answers into values that update themselves, and evaluate again only when something they read has changed. The React hooks and Vue composables are built on it, so most applications never import it. Reach for it in plain JavaScript, Preact, Lit or another signals library, or for a value the hooks do not cover.

The package is experimental: its API may change in a minor release. Say so when proposing it.

## Create a reader

```js
import { createFeaturevisor } from '@featurevisor/sdk'
import { createSignals } from '@featurevisor/signals'

const f = createFeaturevisor({ datafile, context: { userId: 'user-4', country: 'nl' } })
const signals = createSignals(f)

const checkout = signals.flag('checkout')
checkout.read() // true

const stop = checkout.listen(() => console.log(checkout.read()))
f.setContext({ country: 'de' }) // logs false when checkout reads country
stop()
```

- Name the reader `signals`, never `fv`, as the SDK instance is `f`.
- `flag(key)`, `variation(key)`, `variable(featureKey, variableKey)` and `variable(globalKey)` make one value each. `flags(keys)` gives one value per key, and `everyFlag(keys)` and `someFlag(keys)` stop at the first feature that decides.
- `read()` answers now. `listen(changed)` calls back when the answer changes and returns a function that stops it. A value listens to the instance only while something listens to it.
- Each call to a reader makes a new value, so keep the value you read and listen to.
- Values only read. Change the instance with `setContext`, `setDatafile` and the sticky setters.

## What updates a value

A value evaluates again only when a change touches what its last answer read: `setDatafile` for a feature, global variable or segment it read, `setContext` for a top level key it read, and sticky values for a feature or variable it named. Dependencies count, such as a feature another requires. An equal answer keeps the previous object, flags and variations by identity, variables and `from` answers by value. One SDK change calls each changed value's listeners once, after every value has answered.

## Context, scopes and combinations

- A value's own context merges over the instance's: `signals.flag('checkout', { country: 'nl' })`. A function in its place, `() => ({ country: session.country })`, is read each time, and with an adapter a function that reads the library's signals or refs is followed.
- `signals.scope(context)` gives a reader whose values all merge that context under their own, as `FeaturevisorScope` does. Scopes nest.
- `signals.from((context) => ..., context)` makes one value from any function of a context, such as several getters or another package's. It follows exactly what those evaluations read. `{ equals }` compares answers another way, and `{ precise: false }` asks again on every change, for a function that reads state outside the context.
- `signals.revision` holds the datafile's revision. A reader has no loading status, since whoever sets the datafile knows when it arrives.
- `createSignals(f, { precise, freeze, copy })`: `precise: false` asks every value again on every change, `freeze` (on in development builds) freezes kept values, and `copy` gives each value its own copy.

## Adapters

| Import                         | Values are                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `@featurevisor/signals`        | Sources, with `read` and `listen`                                                              |
| `@featurevisor/signals/preact` | Preact `ReadonlySignal`s, for `@preact/signals-core`                                           |
| `@featurevisor/signals/tc39`   | `Signal.Computed` values from `signal-polyfill`, for Lit and the TC39 proposal, ES module only |
| `@featurevisor/signals/react`  | `useSource(value)`, which renders again when it changes                                        |
| `@featurevisor/signals/vue`    | `useSource(value)`, a readonly ref                                                             |

In React, `useSignals()` from `@featurevisor/react` returns the provider's reader, and in Vue `useSignals()` from `@featurevisor/vue` the application's ([sdk-react.md](sdk-react.md), [sdk-vue.md](sdk-vue.md)). `createReader(f, wrap)` wraps every value for another library, such as Svelte stores.

## Guidance

- A module that changes answers from application state should take that state from the context. Otherwise create the reader with `precise: false`.
- A child instance cannot say what an answer read, so its values ask again on every change to its own context and sticky values, and to its parent's datafile and context.
- Reading on a server evaluates without listening, so nothing attaches to a shared instance.
- An evaluation that throws throws from `read()`. A listener that throws is reported through `console.error`, and the others still run.
