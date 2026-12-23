import { defineConfig } from '@playwright/test';

// The tests reset the sandbox, so they use the test database, never the one you work in.
const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'jdbc:postgresql://localhost:5432/agentpe_test';

const SWITCH = 'http://localhost:8092';

export default defineConfig({
  testDir: 'e2e',
  // One sandbox, one test at a time.
  workers: 1,
  timeout: 20_000,
  use: { baseURL: 'http://localhost:3100' },
  webServer: [
    {
      command: '../agentpe serve',
      url: `${SWITCH}/healthz`,
      env: {
        PORT: '8092',
        DATABASE_URL,
        DEMO_GROCER_WEBHOOK_URL: 'http://localhost:3100/api/webhooks/agentpe',
      },
      timeout: 120_000,
    },
    {
      command: 'next start --port 3100',
      url: 'http://localhost:3100/api/sim',
      env: {
        AGENTPE_SWITCH_URL: SWITCH,
        AP2_URL: 'http://localhost:8111',
        STORE_URL: 'http://localhost:3100',
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
    {
      command: 'node ../bridges/ap2/src/http.ts',
      url: 'http://localhost:8111/healthz',
      env: { PORT: '8111', AGENTPE_SWITCH_URL: SWITCH },
    },
    {
      command: 'node ../bridges/mcp/src/http.ts',
      url: 'http://localhost:8101/healthz',
      env: { PORT: '8101', AGENTPE_SWITCH_URL: SWITCH },
    },
  ],
});
