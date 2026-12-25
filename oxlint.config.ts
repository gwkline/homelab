import core from "ultracite/oxlint/core";

export default {
  ...core,
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    "deploy/photos/base/check-media.mjs",
    "deploy/policies/base/egress-canary.mjs",
    "deploy/work-t3code-desktop/base/work-vm-client.mjs",
  ],
  options: { ...core.options, typeAware: true },
  overrides: [
    ...(core.overrides ?? []),
    {
      // Tests drive state machines step by step, stub node APIs, and keep
      // fixtures shaped like real payloads.
      files: ["**/tests/**"],
      rules: {
        "no-await-in-loop": "off",
        "no-promise-executor-return": "off",
        "no-template-curly-in-string": "off",
        "promise/avoid-new": "off",
        "promise/param-names": "off",
        "promise/prefer-await-to-callbacks": "off",
        "require-await": "off",
        "sort-keys": "off",
        "unicorn/no-await-expression-member": "off",
      },
    },
    {
      // Sequential-by-design loops (rate limits, leases, ordered upserts) and
      // Promise wrappers around callback-style node:http / node:net.
      files: ["apps/knowledge/server/ingest/worker.ts"],
      rules: {
        "no-await-in-loop": "off",
        "promise/avoid-new": "off",
      },
    },
    {
      // FNV-1a hashing is bitwise by definition.
      files: ["apps/knowledge/eval/rank.ts"],
      rules: { "no-bitwise": "off" },
    },
    {
      // Annotation order is part of the deployer's render parity fixtures.
      files: ["deploy/deployer/src/shared.ts"],
      rules: { "sort-keys": "off" },
    },
    {
      // Specimen files for the anti-slop gate: each one deliberately
      // contains the violation its rule bans, so the ordinary linter
      // would flag the point of the file. ts-slop's self-test is the
      // only judge that matters for them.
      files: ["scripts/ts-slop-fixtures/**"],
      rules: {
        "typescript/no-explicit-any": "off",
        "typescript/no-non-null-assertion": "off",
        "unicorn/no-empty-file": "off",
      },
    },
    {
      // The metrics fixture's seeded integer hash is bitwise by
      // definition, and its magic constants are one word each — it is
      // what makes the fixture deterministic.
      files: ["packages/victoriametrics/src/fake.ts"],
      rules: {
        "no-bitwise": "off",
        "unicorn/numeric-separators-style": "off",
      },
    },
    {
      // The fixture world's addressable noise is the same seeded
      // integer hash, in its own package: bitwise by definition, magic
      // constants one word each.
      files: ["packages/fixtures/src/seed.ts"],
      rules: {
        "no-bitwise": "off",
        "unicorn/numeric-separators-style": "off",
      },
    },
    {
      // Effect idioms read as violations to rules written for plain async
      // code: Schema's value+type export is declaration merging, the
      // generator in Effect.gen takes its span name from the wrapper,
      // dual data-first calls like Effect.map(fn, arg) look like a
      // thisArg, handlers are callback-shaped by design, the watch loop
      // is mutually recursive by construction, and Schema.TaggedError
      // builds error classes through a call expression whose unsafe
      // autofix would corrupt them.
      files: [
        "apps/email-triage/**/*.ts",
        "packages/**/*.ts",
        "apps/console/**/*.ts",
        "tools/apps-iac/**/*.ts",
        "tools/bootstrap-iac/**/*.ts",
        "tools/host-ops/**/*.ts",
        "apps/hermes/**/*.ts",
      ],
      rules: {
        "func-names": "off",
        "no-redeclare": "off",
        "no-use-before-define": "off",
        "promise/prefer-await-to-callbacks": "off",
        "unicorn/no-array-method-this-argument": "off",
        "unicorn/throw-new-error": "off",
      },
    },
    {
      // The screenshot harness and the perf checks are sequential
      // drivers by contract: screenshots and budget steps must run in
      // one fixed order (determinism), and the child-process boundary
      // (spawn/exit) is callback-shaped by design.
      files: ["apps/console/e2e/harness/**", "apps/console/perf/**"],
      rules: {
        "no-await-in-loop": "off",
        "promise/avoid-new": "off",
        "promise/param-names": "off",
      },
    },
  ],
  rules: {
    ...core.rules,
    // Boundary and Effect checks cover the repo's conventions for unknown
    // values and Effect control flow. Keep type-aware promise checks on.
    "typescript/consistent-return": "off",
    "typescript/dot-notation": "off",
    "typescript/no-base-to-string": "off",
    "typescript/no-confusing-void-expression": "off",
    "typescript/no-duplicate-type-constituents": "off",
    "typescript/no-floating-promises": [
      "error",
      {
        allowForKnownSafeCalls: [
          {
            from: "package",
            name: ["describe", "it", "test"],
            package: "node:test",
          },
        ],
      },
    ],
    "typescript/no-misused-spread": "off",
    "typescript/no-redundant-type-constituents": "off",
    "typescript/no-unnecessary-boolean-literal-compare": "off",
    "typescript/no-unnecessary-template-expression": "off",
    "typescript/no-unnecessary-type-arguments": "off",
    "typescript/no-unnecessary-type-assertion": "off",
    "typescript/no-unnecessary-type-conversion": "off",
    "typescript/no-unsafe-argument": "off",
    "typescript/no-unsafe-assignment": "off",
    "typescript/no-unsafe-call": "off",
    "typescript/no-unsafe-member-access": "off",
    "typescript/no-unsafe-return": "off",
    "typescript/no-unsafe-type-assertion": "off",
    "typescript/non-nullable-type-assertion-style": "off",
    "typescript/prefer-nullish-coalescing": "off",
    "typescript/prefer-regexp-exec": "off",
    "typescript/promise-function-async": "off",
    "typescript/require-array-sort-compare": "off",
    "typescript/restrict-template-expressions": "off",
    "typescript/return-await": "off",
    "typescript/strict-boolean-expressions": "off",
    "typescript/strict-void-return": "off",
    "typescript/switch-exhaustiveness-check": [
      "error",
      { considerDefaultExhaustiveForUnions: true },
    ],
    "typescript/unbound-method": "off",
    "typescript/use-unknown-in-catch-callback-variable": "off",
    "unicorn/consistent-function-scoping": "off",
  },
};
