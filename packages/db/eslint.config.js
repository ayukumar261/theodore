// ESLint
import { config } from "@repo/eslint-config/base";

/** @type {import("eslint").Linter.Config[]} */
export default [
  ...config,
  // kysely-codegen writes this file, so it is never edited by hand
  { ignores: ["src/types.ts"] },
];
