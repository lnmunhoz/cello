import cloudflare from '@cloudflare/oxlint-config';
import { defineConfig } from 'oxlint';

const tests = ['**/*.{test,spec}.{ts,tsx}', '**/test/**', 'e2e/**', 'apps/desktop/e2e/**'];

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [
    ...cloudflare.ignorePatterns,
    'spikes/**', // throwaway experiments, not shipped
    '.cello/**', // dev data folder
    'apps/cli/.build/**', // build output
    'release/**', // build output
    'test-results/**', // test output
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
