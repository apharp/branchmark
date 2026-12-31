import { defineConfig, devices } from "@playwright/test";
/** Tests of the built web app in a real browser. Each one starts its own server with sample notes. */
export default defineConfig({ testDir: "tests/browser", outputDir: "dist/browser-tests", fullyParallel: true, timeout: 45_000, expect: { timeout: 8_000 }, reporter: "list",
  use: { ...devices["Desktop Chrome"], viewport: { width: 1360, height: 860 }, trace: "retain-on-failure" } });
