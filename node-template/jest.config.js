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
  // Keeps a developer's own COGNIPIPE_ALLOWED_* variables out of the tests. The path is correct
  // once this folder is copied to nodes/<name>/, as CONTRIBUTING describes.
  setupFiles: ['<rootDir>/../../jest.env-isolation.cjs'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts', '!src/index.ts'],
  coverageThreshold: { global: { lines: 80 } },
};
