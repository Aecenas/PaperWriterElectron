import { defineConfig } from "@playwright/test";
import base from "./playwright.config.js";

// Run explicitly on a matching Windows/Chromium installation. Never silently
// accept a missing reference during a comparison.
export default defineConfig({
  ...base,
  testDir: "./tests/visual",
  snapshotPathTemplate: "{testDir}/reference/{arg}{ext}",
  outputDir: "../../../output/playwright/visual",
  updateSnapshots: "none",
  retries: 0,
  workers: 1,
  reporter: "line",
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      caret: "hide",
      scale: "css",
      threshold: 0.1,
      maxDiffPixelRatio: 0.0005,
    },
  },
});
