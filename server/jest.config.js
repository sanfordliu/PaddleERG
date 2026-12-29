/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src'],
  moduleNameMapper: {
    '^@paddleerg/shared$': '<rootDir>/../shared/src/index.ts',
  },
  testMatch: ['**/__tests__/**/*-test.ts', '**/?(*.)+(spec|test).ts'],
  collectCoverageFrom: [
    'src/strava/**/*.ts',
    'src/account/**/*.ts',
    'src/ai/**/*.ts',
    'src/cognito/**/*.ts',
    'src/routes/**/*.ts',
    'src/mcp/**/*.ts',
    'src/auth/**/*.ts',
    'src/http/**/*.ts',
    'src/app.ts',
    '!**/__tests__/**',
    // store.ts needs DynamoDB Local (CI + deploy set DATA_TEST_ENDPOINT).
    ...(process.env.DATA_TEST_ENDPOINT ? [] : ['!src/account/store.ts']),
  ],
  coverageDirectory: 'coverage',
  coverageReporters: ['text', 'lcov'],
  coverageThreshold: {
    global: {
      branches: 60,
      functions: 60,
      lines: 60,
      statements: 60,
    },
    './src/strava/': {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },
  clearMocks: true,
};
