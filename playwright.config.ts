import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests",
  fullyParallel: false,
  workers: 1,
  timeout: 30000,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:15173",
    viewport: { width: 1440, height: 1000 },
    colorScheme: process.env.KINLET_TEST_THEME === "dark" ? "dark" : "light",
    headless: true,
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ["--no-sandbox"],
    },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: "npm exec vite -- --host 127.0.0.1 --port 15173 --strictPort",
      url: "http://127.0.0.1:15173",
      reuseExistingServer: false,
      timeout: 20000,
    },
    {
      command:
        "npm exec vite -- --mode forge --config tests/forge-ui.config.mts",
      url: "http://127.0.0.1:15176",
      reuseExistingServer: false,
      timeout: 20000,
    },
  ],
});
