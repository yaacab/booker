import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

// A fresh synthetic database keeps the empty-state and membership fixtures
// independent of the other smoke and pagination scenarios.
export default defineConfig(isolated, {
  testMatch: [
    "calendar-slots-error.spec.ts",
    "favorite-read-error.spec.ts",
    "saved-search-error.spec.ts",
    "venue-halls-error.spec.ts",
  ],
});
