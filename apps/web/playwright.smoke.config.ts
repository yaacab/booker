import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

export default defineConfig(isolated, {
  testMatch: ["flow.spec.ts", "cabinets-cross-role.spec.ts", "cabinet-a11y.spec.ts", "search-filters.spec.ts", "hold-conflict-browser.spec.ts"],
});
