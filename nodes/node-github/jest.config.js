/**
 * @module jest.config
 *
 * Jest configuration for @cognipipe/node-github. ts-jest compiles the sources with
 * tsconfig.test.json, and the moduleNameMapper strips the `.js` extension that
 * production imports require so Jest resolves the `.ts` file behind them.
 * Coverage threshold: 80% of lines, the minimum for `nodes/*` (see CONTRIBUTING.md).
 */

/** @type {import('ts-jest').JestConfigWithTsJest} */
export default {
  testEnvironment: 'node',
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: './tsconfig.test.json' }],
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  testMatch: ['**/__tests__/**/*.test.ts'],
  // Keeps a developer's own COGNIPIPE_ALLOWED_* variables out of the tests.
  setupFiles: ['<rootDir>/../../jest.env-isolation.cjs'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts', '!src/index.ts'],
  coverageThreshold: { global: { lines: 80 } },
};
