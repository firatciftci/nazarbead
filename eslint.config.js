import antfu from "@antfu/eslint-config";

export default antfu({
  type: "lib",
  ignores: [
    "**/*.md",
    "dist/**",
    "android/**",
    "swift/**",
    "samples/**",
    "test/fixtures/**",
    "src/translate-worker.generated.ts",
  ],
  stylistic: false,
  markdown: false,
  antislop: true,
  typescript: {
    tsconfigPath: "tsconfig.json",
    erasableOnly: true,
    overrides: {
      "ts/array-type": ["error", { default: "generic" }],
      "ts/consistent-indexed-object-style": ["error", "record"],
      "ts/consistent-type-definitions": "off",
      "ts/consistent-type-imports": [
        "warn",
        { prefer: "type-imports", fixStyle: "separate-type-imports" },
      ],
      "ts/method-signature-style": "off",
      "ts/no-dynamic-delete": "error",
      "ts/no-explicit-any": "error",
      "ts/no-inferrable-types": "error",
    },
    overridesTypeAware: {
      "ts/non-nullable-type-assertion-style": "error",
      "ts/no-array-delete": "error",
      "ts/no-deprecated": "error",
      "ts/no-duplicate-type-constituents": "error",
      "ts/no-redundant-type-constituents": "error",
      "ts/no-unnecessary-boolean-literal-compare": "error",
      "ts/no-unnecessary-condition": "error",
      "ts/prefer-includes": "warn",
      "ts/prefer-nullish-coalescing": "error",
      "ts/prefer-optional-chain": "warn",
      "ts/prefer-regexp-exec": "error",
      "ts/prefer-string-starts-ends-with": "error",
      "ts/switch-exhaustiveness-check": [
        "warn",
        { considerDefaultExhaustiveForUnions: true },
      ],
      "ts/use-unknown-in-catch-callback-variable": "error",
    },
  },
  unicorn: {
    allRecommended: true,
    overrides: {
      "unicorn/better-regex": "error",
      "unicorn/filename-case": [
        "error",
        {
          case: "kebabCase",
          ignore: ["README.md", "CHANGELOG.md", "LICENSE", String.raw`^\+`],
        },
      ],
      "unicorn/import-style": "off",
      "unicorn/max-nested-calls": "off",
      "unicorn/name-replacements": "off",
      "unicorn/no-break-in-nested-loop": "off",
      "unicorn/no-nested-ternary": "off",
      "unicorn/no-non-function-verb-prefix": "off",
      "unicorn/no-null": "off",
      "unicorn/no-unsafe-string-replacement": "off",
      "unicorn/no-negated-condition": "off",
      "unicorn/no-top-level-side-effects": "off",
      "unicorn/no-thenable": "off",
      "unicorn/prefer-add-event-listener": "off",
      "unicorn/prefer-await": "off",
      "unicorn/prefer-default-parameters": "off",
      "unicorn/prefer-iterator-to-array": "off",
      "unicorn/prefer-math-min-max": "off",
      "unicorn/prevent-abbreviations": "off",
      "unicorn/prefer-ternary": "off",
      "unicorn/single-line-block-comment-style": "off",
    },
  },
  imports: {
    overrides: {
      "perfectionist/sort-imports": [
        "error",
        { newlinesBetween: 0, order: "asc", type: "natural" },
      ],
    },
  },
  rules: {
    "antfu/no-top-level-await": ["off"],
    "jsonc/sort-keys": "off",
    "node/no-process-env": "error",
    "no-console": ["error", { allow: ["warn", "error"] }],
  },
}).append(
  {
    files: ["test/**", "scripts/**", "*.config.ts"],
    rules: { "ts/explicit-function-return-type": "off" },
  },
  {
    files: ["test/**"],
    rules: {
      "test/no-import-node-test": "off",
      "ts/no-unnecessary-condition": "off",
      "ts/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["test", "it"] },
          ],
        },
      ],
      "node/no-process-env": "off",
      "unicorn/consistent-function-scoping": "off",
      "unicorn/no-await-expression-member": "off",
      "unicorn/no-incorrect-template-string-interpolation": "off",
      "unicorn/no-unnecessary-parameters": "off",
      "unicorn/require-array-sort-compare": "off",
    },
  },
  {
    files: ["src/{apple,r8,translate-worker}.ts"],
    rules: {
      "regexp/optimal-quantifier-concatenation": "off",
      "sonarjs/cognitive-complexity": "off",
    },
  },
  {
    files: ["src/mcp.ts"],
    rules: { "ts/explicit-function-return-type": "off" },
  },
  { files: ["src/node.ts"], rules: { "no-unmodified-loop-condition": "off" } },
  {
    files: ["src/cli.ts", "scripts/**"],
    rules: { "no-console": "off", "node/no-process-env": "off" },
  },
);
