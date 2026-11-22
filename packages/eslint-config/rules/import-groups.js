// Node
import path from "node:path";

// Constants
const GROUPS = [
  { label: "Node", packages: [/^node:/] },
  {
    label: "ESLint",
    packages: [
      /^eslint(-|\/|$)/,
      /^@eslint\//,
      /^@babel\/eslint-parser$/,
      /^@next\/eslint-plugin-next$/,
      /^globals$/,
      /^@repo\/eslint-config\//,
    ],
    files: [/\/packages\/eslint-config\//],
  },
  {
    label: "Temporal",
    packages: [/^@temporalio\//],
    files: [/\/src\/clients\/temporal\//],
  },
  {
    label: "Database",
    packages: [/^@repo\/db$/, /^kysely$/, /^pg$/],
    files: [/\/src\/clients\/database\//, /\/packages\/db\/src\//],
  },
  {
    label: "OpenRouter",
    packages: [/^openai(\/|$)/],
    files: [/\/src\/clients\/openrouter\//],
  },
  {
    label: "Linq",
    packages: [/^@linqapp\//],
    files: [/\/src\/clients\/linq\//, /\/src\/webhooks\/linq\//],
  },
  { label: "Cron Parser", packages: [/^cron-parser$/] },
  { label: "Zod", packages: [/^zod$/] },
  { label: "Agent", files: [/\/src\/agent\//] },
  { label: "Activities", files: [/\/src\/activities\//] },
  { label: "Tools", files: [/\/src\/tools\//] },
];

/**
 * findGroup finds the group an import belongs to.
 *
 * @param source - The import's module specifier, such as "zod" or "./types".
 * @param filename - The file that contains the import.
 * @returns The group's index in GROUPS, or -1 when no group matches.
 */
function findGroup(source, filename) {
  // Match relative imports by the file they resolve to
  const relative = source.startsWith(".");
  const target = relative
    ? path.resolve(path.dirname(filename), source).split(path.sep).join("/")
    : source;
  return GROUPS.findIndex((group) =>
    (relative ? group.files : group.packages)?.some((pattern) =>
      pattern.test(target),
    ),
  );
}

/**
 * importGroups requires imports in labeled groups, such as:
 *
 *     // Node
 *     import { test } from "node:test";
 *
 *     // Database
 *     import type { Database } from "@repo/db";
 *
 * Groups follow the order of GROUPS, with one blank line between them, and a
 * file only labels the groups it uses. Within a group, packages come before
 * relative imports, each sorted by name. A new kind of import needs a group
 * in GROUPS first. --fix rewrites the imports into this layout, unless they
 * carry other comments.
 */
export default {
  meta: {
    type: "layout",
    fixable: "code",
    schema: [],
    messages: {
      top: "Move every import to the top of the file.",
      unknown:
        'No import label covers "{{source}}"; add one to GROUPS in packages/eslint-config/rules/import-groups.js.',
      layout: "Group the imports under these labels, in order: {{labels}}.",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    return {
      Program(program) {
        // Require every import before any other code
        const imports = program.body.filter(
          (node) => node.type === "ImportDeclaration",
        );
        if (imports.length === 0) return;
        if (program.body[imports.length - 1] !== imports.at(-1)) {
          context.report({ node: imports.at(-1), messageId: "top" });
          return;
        }

        // Find each import's group
        const entries = imports.map((node, position) => ({
          node,
          position,
          source: node.source.value,
          group: findGroup(node.source.value, context.filename),
        }));
        const unknown = entries.filter((entry) => entry.group === -1);
        for (const entry of unknown) {
          context.report({
            node: entry.node,
            messageId: "unknown",
            data: { source: entry.source },
          });
        }
        if (unknown.length > 0) return;

        // Write the expected layout: groups in order, packages first, by name
        entries.sort(
          (a, b) =>
            a.group - b.group ||
            Number(a.source.startsWith(".")) -
              Number(b.source.startsWith(".")) ||
            (a.source < b.source ? -1 : a.source > b.source ? 1 : 0) ||
            a.position - b.position,
        );
        const groups = [];
        for (const entry of entries) {
          if (groups.at(-1)?.index !== entry.group)
            groups.push({ index: entry.group, entries: [] });
          groups.at(-1).entries.push(entry);
        }
        const labels = groups.map((group) => GROUPS[group.index].label);
        const expected = groups
          .map((group, index) =>
            [
              `// ${labels[index]}`,
              ...group.entries.map((entry) => sourceCode.getText(entry.node)),
            ].join("\n"),
          )
          .join("\n\n");

        // Read the current layout, including the labels above the first import
        let start = imports[0].range[0];
        let line = imports[0].loc.start.line;
        for (const comment of sourceCode
          .getCommentsBefore(imports[0])
          .reverse()) {
          if (comment.type !== "Line" || comment.loc.end.line !== line - 1)
            break;
          start = comment.range[0];
          line = comment.loc.start.line;
        }
        const end = imports.at(-1).range[1];
        if (sourceCode.text.slice(start, end) === expected) return;

        // Fix only when every comment between the imports is a label
        const fixable = sourceCode
          .getAllComments()
          .filter(
            (comment) =>
              comment.range[0] >= start &&
              comment.range[1] <= end &&
              !imports.some(
                (node) =>
                  comment.range[0] >= node.range[0] &&
                  comment.range[1] <= node.range[1],
              ),
          )
          .every(
            (comment) =>
              comment.type === "Line" &&
              GROUPS.some((group) => comment.value === ` ${group.label}`),
          );
        context.report({
          node: imports[0],
          messageId: "layout",
          data: { labels: labels.join(", ") },
          fix: fixable
            ? (fixer) => fixer.replaceTextRange([start, end], expected)
            : null,
        });
      },
    };
  },
};
