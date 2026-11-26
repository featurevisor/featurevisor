# @featurevisor/schemas

Validate data in your application against schemas defined in your Featurevisor project and delivered in its datafiles. Rules such as how long a display name may be, or which countries a sign up form accepts, then change in a pull request, without a deploy. Each schema comes as a [Standard Schema](https://standardschema.dev), so tRPC, Hono, React Hook Form, TanStack Form and every other library that takes one takes it.

This package is experimental: its API may change in a minor release.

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

`@featurevisor/schemas/react` adds a provider and hooks for forms, with `react` and `@featurevisor/react` as optional peer dependencies.

See the documentation:

- [Schemas](https://featurevisor.com/docs/schemas/), for writing and delivering them
- [Schema rules](https://featurevisor.com/docs/schemas/rules/) and [Schema annotations](https://featurevisor.com/docs/schemas/annotations/)
- [The JavaScript SDK](https://featurevisor.com/docs/sdks/javascript/#schemas), for validating
- [React](https://featurevisor.com/docs/react/#schemas), for forms

## License

MIT © [Fahad Heylaal](https://fahad19.com)
