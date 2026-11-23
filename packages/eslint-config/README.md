# @repo/eslint-config

Shared ESLint configurations. Each package's `eslint.config` file extends one of them.

| Export                               | What it is for                                                                                                                                  |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `@repo/eslint-config/base`           | TypeScript packages, such as `apps/worker` and `packages/db`. Enforces labeled import groups and a TSDoc comment on every function declaration. |
| `@repo/eslint-config/next-js`        | A Next.js app.                                                                                                                                  |
| `@repo/eslint-config/react-internal` | A React library.                                                                                                                                |

Every rule reports a warning, and each package lints with `--max-warnings 0`, so any warning fails `pnpm lint`.

Imports go in groups, each under a one-line label such as `// Node` or `// Database`. The labels, their order, and which imports belong to each are listed in `GROUPS` in [`rules/import-groups.js`](rules/import-groups.js). A new kind of import needs a group there first, and `eslint --fix` arranges the imports.
