import { defineConfig } from "@playwright/test";

const chromiumPath = process.env.PW_CHROMIUM_PATH;

export default defineConfig({
  testDir: "e2e",
  use: {
    // Local replay: PW_VIDEO_ON_FAILURE=1 npm run e2e (requires Playwright FFmpeg).
    video: process.env.PW_VIDEO_ON_FAILURE === "1" && !process.env.CI ? "retain-on-failure" : "off",
    baseURL: "http://localhost:15175",
    // Use an explicit local browser, or Playwright-managed Chromium in CI.
    launchOptions: chromiumPath ? { executablePath: chromiumPath } : {},
  },
  webServer: {
    command: "npm run dev -- --port 15175",
    url: "http://localhost:15175",
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
  },
});
