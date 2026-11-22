// ESLint
import babelParser from "@babel/eslint-parser";
import js from "@eslint/js";
import eslintConfigPrettier from "eslint-config-prettier";
import jsdoc from "eslint-plugin-jsdoc";
import onlyWarn from "eslint-plugin-only-warn";
import turboPlugin from "eslint-plugin-turbo";
import importGroups from "./rules/import-groups.js";

/**
 * config is the ESLint configuration that every package extends.
 *
 * Besides the recommended rules, it enforces the repository's conventions:
 * imports in labeled groups, and a TSDoc comment on every function
 * declaration that starts with the function's name and documents each
 * parameter and return value.
 *
 * @type {import("eslint").Linter.Config[]}
 */
export const config = [
  js.configs.recommended,
  eslintConfigPrettier,
  {
    languageOptions: {
      parser: babelParser,
      parserOptions: {
        requireConfigFile: false,
        babelOptions: {
          presets: ["@babel/preset-typescript"],
        },
      },
    },
    plugins: {
      turbo: turboPlugin,
      repo: { rules: { "import-groups": importGroups } },
    },
    rules: {
      "turbo/no-undeclared-env-vars": "warn",
      // Labeled import groups; see rules/import-groups.js
      "repo/import-groups": "warn",
      // Sorted names inside each import's braces
      "sort-imports": [
        "warn",
        { ignoreCase: true, ignoreDeclarationSort: true },
      ],
    },
  },
  {
    files: ["**/*.ts"],
    plugins: { jsdoc },
    settings: { jsdoc: { mode: "typescript" } },
    rules: {
      // TypeScript checks these; the core rules do not understand types
      "no-undef": "off",
      "no-unused-vars": "off",
      "jsdoc/require-jsdoc": [
        "warn",
        { publicOnly: false, require: { FunctionDeclaration: true } },
      ],
      // "name does X." with the function's name first
      "jsdoc/match-description": [
        "warn",
        { mainDescription: "^\\n?[a-z][A-Za-z0-9]* [\\s\\S]*\\.\\s*$" },
      ],
      "jsdoc/require-description": "warn",
      "jsdoc/require-param": "warn",
      "jsdoc/require-param-description": "warn",
      "jsdoc/require-hyphen-before-param-description": "warn",
      "jsdoc/check-param-names": "warn",
      "jsdoc/require-returns": "warn",
      "jsdoc/require-returns-description": "warn",
      "jsdoc/check-tag-names": "warn",
      "jsdoc/check-alignment": "warn",
      "jsdoc/no-multi-asterisks": "warn",
      "jsdoc/no-types": "warn",
      "jsdoc/tag-lines": ["warn", "any", { startLines: 1 }],
    },
  },
  {
    plugins: {
      onlyWarn,
    },
  },
  {
    ignores: ["dist/**"],
  },
];
