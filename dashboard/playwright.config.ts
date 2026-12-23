import { defineConfig } from '@playwright/test';

// The tests reset the sandbox, so they use the test database, never the one you work in.
const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'jdbc:postgresql://localhost:5432/agentpe_test';

export default defineConfig({
  testDir: 'e2e',
  // One sandbox, one test at a time.
  workers: 1,
  timeout: 20_000,
  use: { baseURL: 'http://localhost:4173' },
  webServer: [
    {
      command: '../agentpe serve',
      url: 'http://localhost:8090/healthz',
      env: { PORT: '8090', DATABASE_URL },
      timeout: 120_000,
    },
    {
      command: 'vite preview --port 4173 --strictPort',
      url: 'http://localhost:4173',
      env: { SWITCH_URL: 'http://localhost:8090' },
    },
  ],
});
