import { defineConfig, devices } from '@playwright/test';
import { loadEnvConfig } from '@next/env';

// Tự động nạp các biến môi trường từ .env.local
loadEnvConfig(process.cwd());

const webServer = process.env.CI
  ? [
      {
        command: 'npm run start --prefix backend',
        url: 'http://localhost:4000/api/health',
        env: {
          PORT: '4000',
          NEXT_PUBLIC_SUPABASE_URL: 'https://ci.invalid',
          NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'ci-placeholder',
          DATABASE_URL: 'postgresql://localhost/ci',
        },
        reuseExistingServer: false,
        timeout: 120 * 1000,
      },
      {
        command: 'npm run dev:web',
        url: 'http://localhost:3000',
        reuseExistingServer: false,
        timeout: 120 * 1000,
      },
    ]
  : {
      command: 'npm run dev',
      url: 'http://localhost:3000',
      reuseExistingServer: true,
      timeout: 120 * 1000,
    };

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer,
});