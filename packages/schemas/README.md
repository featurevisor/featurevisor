# @featurevisor/schemas

Validate data in your application against schemas defined in your Featurevisor project and delivered in its datafiles. Rules such as how long a display name may be, or which countries a sign up form accepts, then change in a pull request, without a deploy. Each schema comes as a [Standard Schema](https://standardschema.dev), so tRPC, Hono, React Hook Form, TanStack Form and every other library that takes one takes it.

This package is experimental: its API may change in a minor release. [What stays the same](https://featurevisor.com/docs/schemas/#what-stays-the-same) lists what changes only in a major one, such as what a schema holds and an issue's codes.

## Installation

```bash
npm install @featurevisor/sdk @featurevisor/schemas
```

## Usage

Create a schemas instance from the SDK instance, and validate with it:

```ts
import { createFeaturevisor } from "@featurevisor/sdk";
import { createSchemas } from "@featurevisor/schemas";

const f = createFeaturevisor({ datafile });
const s = createSchemas(f);

s.validate("signUp", { email: "user-1@example.com", displayName: "A", country: "nl" }).issues;
// [{ path: ["displayName"], code: "minLength", ... }]
```

`@featurevisor/schemas-react`, a package of its own, adds a provider and hooks for forms, so this package depends on no React package.

See the documentation:

- [Schemas](https://featurevisor.com/docs/schemas/), for writing and delivering them, with their annotations, mutations and issues
- [The JavaScript SDK](https://featurevisor.com/docs/sdks/javascript/#schemas), for validating
- [React](https://featurevisor.com/docs/react/#schemas), for forms

## License

MIT © [Fahad Heylaal](https://fahad19.com)
