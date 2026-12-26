import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

// Run each spec in its own freshly seeded database; the artist fixtures are
// shared within a spec but never between the role acceptance scenarios.
export default defineConfig(isolated, {
  testMatch: [
    "artist-deal-partial.spec.ts",
    "customer-deal-partial.spec.ts",
    "message-inbox-error.spec.ts",
    "venue-deal-partial.spec.ts",
  ],
});
