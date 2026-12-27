[![Featurevisor](./assets/banner-bordered.png)](https://featurevisor.com)

<div align="center">
  <h3><strong>Feature management with version control</strong></h3>
</div>

<div align="center">
  <small>Manage your feature flags, experiment variations, variables for remote configuration<br />declaratively from the comfort of your Git workflow.</small>
</div>

<div align="center">
  <h3>
    <a href="https://featurevisor.com">
      Website
    </a>
    <span> | </span>
    <a href="https://featurevisor.com/docs/quick-start">
      Documentation
    </a>
    <span> | </span>
    <a href="https://github.com/featurevisor/featurevisor/issues">
      Issues
    </a>
    <span> | </span>
    <a href="https://featurevisor.com/docs/contributing">
      Contributing
    </a>
    <span> | </span>
    <a href="https://github.com/featurevisor/featurevisor/blob/main/CHANGELOG.md">
      Changelog
    </a>
  </h3>
</div>

<div align="center">
  <sub>Built by
  <a href="https://twitter.com/fahad19">@fahad19</a> and
  <a href="https://github.com/featurevisor/featurevisor/graphs/contributors">
    contributors
  </a>
</div>

---

## How does it work?

It works in three steps:

[![Featurevisor](./assets/flow.png)](https://featurevisor.com)

1. Manage your Featurevisor [project](https://featurevisor.com/docs/projects) in a Git repository
1. Build and upload [datafiles](https://featurevisor.com/docs/building-datafiles) (static JSON files) to your CDN or custom server
1. Fetch the datafile in your application, and evaluate features using [SDKs](https://featurevisor.com/docs/sdks)

## What do I need to bring to use Featurevisor?

- A Git repository for managing your [project](https://featurevisor.com/docs/projects) declaratively
- A CI/CD pipeline (like [GitHub Actions](https://featurevisor.com/docs/integrations/github-actions/)) for building and uploading [datafiles](https://featurevisor.com/docs/building-datafiles)
- A CDN or custom server for serving the generated [datafiles](https://featurevisor.com/docs/building-datafiles)

Featurevisor [SDKs](https://featurevisor.com/docs/sdks/javascript) will take care of the rest for you.

## Understanding the building blocks

The core building blocks of a Featurevisor [project](https://featurevisor.com/docs/projects) are:

- [Attributes](https://featurevisor.com/docs/attributes/): building block for conditions
- [Segments](https://featurevisor.com/docs/segments/): reusable conditions for targeting users
- [Features](https://featurevisor.com/docs/features/): features with flag, variation, and variable definitions
- [Global variables](https://featurevisor.com/docs/variables/#global-variables): independently evaluated configuration values

SDKs evaluate four kinds of values against the [context](https://featurevisor.com/docs/sdks/javascript/#context) your application provides:

- [Flags](https://featurevisor.com/docs/flags/): on/off values against rules
- [Variations](https://featurevisor.com/docs/variations/): string values for A/B tests
- [Feature variables](https://featurevisor.com/docs/variables/): typed values owned by a feature
- [Global variables](https://featurevisor.com/docs/variables/#global-variables): typed values with their own targeting and lifecycle

The JavaScript SDK also evaluates [composed variables](https://featurevisor.com/docs/variables/#compose-values), grouping flags, variations and variables into one object with optional overrides after assembly. Deploy a supporting SDK before serving a composed datafile.

## Where can I use Featurevisor?

[![SDKs](./assets/sdks.png)](https://featurevisor.com/docs/sdks/)

Supported SDKs include:

- [JavaScript](https://featurevisor.com/docs/sdks/javascript)
- [React](https://featurevisor.com/docs/react/)
- [React Native](https://featurevisor.com/docs/react-native/)
- [Vue.js](https://featurevisor.com/docs/vue/)
- [Signals](https://featurevisor.com/docs/signals/)
- [Next.js](https://featurevisor.com/docs/frameworks/nextjs/)
- [Go](https://featurevisor.com/docs/sdks/go/)
- [Python](https://featurevisor.com/docs/sdks/python/)
- [PHP](https://featurevisor.com/docs/sdks/php/)
- [Ruby](https://featurevisor.com/docs/sdks/ruby/)
- [Java](https://featurevisor.com/docs/sdks/java/)
- [Kotlin](https://featurevisor.com/docs/sdks/kotlin/)
- [Swift](https://featurevisor.com/docs/sdks/swift/)
- [Rust](https://featurevisor.com/docs/sdks/rust/)
- [Elixir](https://featurevisor.com/docs/sdks/elixir/)
- [OpenFeature providers](https://featurevisor.com/docs/sdks/openfeature/) for Node.js, browsers, Go, Swift, Java and Kotlin, Ruby, Python, PHP, Rust, and Elixir

## Using Featurevisor with AI agents

Featurevisor ships an official [skill](https://featurevisor.com/docs/skills/) that teaches AI agents (like Claude Code, Cursor, Codex, and OpenCode) how to work with your project: creating features and segments, writing rollout rules and test specs, debugging evaluations, promoting between sets, and integrating SDKs in your applications.

Install it in your Featurevisor project (or your app repository) via [skills.sh](https://skills.sh):

```bash
npx skills add featurevisor/featurevisor
```

Then prompt your agent naturally:

- "Create a `showWishlist` feature, tagged web, starting at 5%"
- "Why is `checkout` disabled for userId 123 in the Netherlands?"
- "Roll out `newEditor` to employees first, then beta users, then everyone"

Pair it with `npx featurevisor catalog` running locally to visually review every change your agent makes, live in the browser. Run `npx featurevisor editor` instead to make changes there yourself, review them and commit them.

The skill's source lives in this repository under [`skills/`](./skills/).

## Why should I use Featurevisor?

Several use cases include:

- [Decoupling application deployments from feature releases](https://featurevisor.com/docs/use-cases/decouple-releases-from-deployments/)
- [Progressive delivery with gradual rollout of features](https://featurevisor.com/docs/use-cases/progressive-delivery/)
- [Testing in production](https://featurevisor.com/docs/use-cases/testing-in-production/)
- [A/B and multivariate experiments](https://featurevisor.com/docs/use-cases/experiments/)
- [Mutually exclusive experiments](https://featurevisor.com/docs/use-cases/mutually-exclusive-experiments/)
- [Role based feature gating](https://featurevisor.com/docs/use-cases/rbac/)
- [User entitlements](https://featurevisor.com/docs/use-cases/entitlements/)
- [Remote configuration with advanced variables](https://featurevisor.com/docs/use-cases/remote-configuration/)
- [Establishing feature ownership and governance](https://featurevisor.com/docs/use-cases/establishing-ownership/)
- [Trunk based development](https://featurevisor.com/docs/use-cases/trunk-based-development/)
- [Aligning multiple teams in a microfrontends architecture](https://featurevisor.com/docs/use-cases/microfrontends/)
- [Feature dependencies management](https://featurevisor.com/docs/use-cases/dependencies/)
- [Deprecating features safely](https://featurevisor.com/docs/use-cases/deprecation/)

# License

MIT © [Fahad Heylaal](https://fahad19.com)
