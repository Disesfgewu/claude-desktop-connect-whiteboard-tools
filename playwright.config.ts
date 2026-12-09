import { defineConfig, devices } from "@playwright/test";

// 端到端測試前請先 npm run build（測試啟動的是 dist/mcp/index.js）
export default defineConfig({
  testDir: "tests/e2e",
  timeout: 90_000,
  workers: 1,
  reporter: [["list"]],
  use: { trace: "retain-on-failure" },
  projects: [
    // Sidecar：Mac 上的瀏覽器、滑鼠事件
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 1024 } } },
    // 近似 iPad Safari（觸控、WebKit）
    { name: "webkit-ipad", use: { ...devices["iPad Pro 11 landscape"] } },
  ],
});
