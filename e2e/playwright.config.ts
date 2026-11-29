import { defineConfig } from "@playwright/test";

// The sites must be built first with NEXT_PUBLIC_SUPABASE_URL=https://e2e.supabase.co (see .github/workflows/ci.yml).
export default defineConfig({
  testDir: "./tests",
  timeout: 30_000,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    trace: "off",
    // Pinned to the Chromium that ships with this Playwright version; CHROMIUM_PATH can point at another.
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
  },
  webServer: { command: "node serve.mjs", port: 4403, reuseExistingServer: !process.env.CI },
});
