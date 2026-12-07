import { defineConfig, devices } from '@playwright/test';
import { ownedWebServer } from './scripts/owned-server.mjs';
import { testPort } from './scripts/worktree-port.mjs';

/**
 * Playwright configuration for Components Marketplace E2E user-flow specs.
 *
 * Specs live in tests/e2e/ and are excluded from the Vitest suite. The normal
 * `pnpm test:e2e` command starts its own built server so it inherits the
 * isolated PostgreSQL schema created by the test wrapper, on this checkout's
 * own port (scripts/worktree-port.mjs), held by scripts/owned-server.mjs so a
 * colliding checkout's server is never tested. Set PLAYWRIGHT_BASE_URL only when
 * deliberately testing an externally managed deployment.
 */
const previewPort = testPort('e2e');
const externalBaseUrl = process.env.PLAYWRIGHT_BASE_URL;
const baseURL = externalBaseUrl || `http://localhost:${previewPort}`;

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: 'list',
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: externalBaseUrl
    ? undefined
    : ownedWebServer({
        port: previewPort,
        timeout: 120_000,
        env: {
          ...process.env,
          NUXT_PUBLIC_MOCK_MODE: 'true',
          NUXT_PUBLIC_BASE_URL_API: '/api',
          // Synthetic public key: Payment Element specs intercept Stripe.js; provider gates remain off.
          NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: process.env.NUXT_PUBLIC_STRIPE_PUBLISHABLE_KEY || 'pk_test_browser_contract_only',
          // Test-only secret: local E2E runs start a built Nitro server against an isolated test schema.
          AUTH_SESSION_SECRET: process.env.AUTH_SESSION_SECRET || 'agent-commerce-playwright-test-session-secret-only',
        },
      }),
});
