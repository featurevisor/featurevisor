# @featurevisor/schemas-react

React hooks for [Featurevisor schemas](https://featurevisor.com/docs/schemas/): `SchemasProvider`, `useSchemas`, `useSchema`, `useValidation`, `useSearch` and `forgetAnswers`, which follow the datafile and the context of `@featurevisor/react`'s provider.

```
npm install @featurevisor/sdk @featurevisor/schemas @featurevisor/react @featurevisor/schemas-react
```

```tsx
import { useSchema, useValidation } from "@featurevisor/schemas-react";
```

The hooks moved here from `@featurevisor/schemas/react`, so `@featurevisor/schemas` itself depends on no React package. Install it at the same version as `@featurevisor/schemas`.

Experimental: the API may change in a minor release until the schemas packages are declared stable.
