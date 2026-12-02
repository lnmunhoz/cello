import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

const tests = ['**/*.{test,spec}.{ts,tsx}', '**/test/**', 'e2e/**', 'apps/desktop/e2e/**'];

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    'spikes/**', // throwaway experiments, not shipped
    'art/**', // promo and icon tooling: plain .mjs scripts outside the typechecked tree, so type-aware fixes can't be checked
    '.cello/**', // dev data folder
    'apps/cli/.build/**', // build output
    'release/**', // build output
    'test-results/**', // test output
    'coverage/**', // test output: the Docker unit step writes it before lint runs
    'playwright-report/**', // test output
  ],
  rules: {
    // Effect's house style is `import * as Effect from 'effect/Effect'`.
    'import/no-namespace': 'off',
    // House style is brace-less one-line `if (x) return`.
    curly: 'off',
    // `T[]` vs `Array<T>`: pure churn, no bug class.
    'typescript/array-type': 'off',
    // We use `!` where a type guard would only add noise.
    'typescript/no-non-null-assertion': 'off',
    // `Effect.gen(function* () { ... })` with no yield is valid Effect code.
    'require-yield': 'off',
    // `...(x ? { a } : {})` is our idiom for optional fields under exactOptionalPropertyTypes.
    'quality/no-conditional-empty-object-spread': 'off',
    // Effect services define small closures inside the layer on purpose.
    'unicorn/consistent-function-scoping': 'off',
    // House style is inline `import { a, type B }`. The rule's fix also rewrites the whole import with
    // single quotes and semicolons, which breaks the house style (and is ~600 lines of diff).
    'import/consistent-type-specifier-style': 'off',
    // House style groups 4-digit numbers too (`8_000`, `4_000`). The rule's default (5+ digits) would strip
    // those separators in ~95 places.
    'unicorn/numeric-separators-style': 'off',
    // Matches `.push` by name, not by type, and merges `a.push(x); a.push(y)` into `a.push(x, y)`. That is
    // wrong for CursorQueue.push, which takes one step: the second one would be dropped (CEL-240).
    'unicorn/prefer-single-call': 'off',
    // Its fix turns `const X: ReadonlyArray<T> = [...]` into `new Set(...)` and leaves the annotation, so
    // typecheck fails (policy.ts, sidebarState.ts, docs/search.ts). A speed-only rule, so off.
    'unicorn/prefer-set-has': 'off',
  },
  overrides: [
    {
      // Scripts, docs tooling and the Electron main process talk to the terminal on purpose.
      files: ['scripts/**', '**/scripts/**', 'docs/**', 'apps/desktop/src/main.ts'],
      rules: { 'no-console': 'off' },
    },
    {
      // Tests build partial fixtures, cast them, and log on purpose.
      files: tests,
      rules: {
        'typescript/no-unsafe-type-assertion': 'off',
        'quality/no-unsafe-dictionary-type': 'off',
        'quality/no-chained-type-assertions': 'off',
        'no-console': 'off',
        'no-empty-pattern': 'off',
      },
    },
  ],
});
