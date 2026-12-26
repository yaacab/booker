import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

// Each spec uses a fresh synthetic fixture database and existing production build.
export default defineConfig(isolated, {
  testMatch: [
    "artist-calendar-read-error.spec.ts",
    "favorites-list-read-error.spec.ts",
    "venue-profile-read-error.spec.ts",
    "venue-calendar-read-error.spec.ts",
    "venue-calendar-hall-identity.spec.ts",
    "venue-calendar-hall-id.spec.ts",
    "venue-calendar-hall-id-real.spec.ts",
    "compare-read-error.spec.ts",
    "studio-stale-draft.spec.ts",
    "studio-partial-submit.spec.ts",
    "studio-hall-preference.spec.ts",
    "studio-retry-alert.spec.ts",
    "studio-autosave-complete-proof.spec.ts",
    "studio-create-idempotency.spec.ts",
    "studio-create-recovery-real.spec.ts",
    "event-read-recovery.spec.ts",
    "studio-create-success-real.spec.ts",
    "studio-m04-finale-reduced.spec.ts",
    "home-owner-fixes.spec.ts",
    "control-room-own-event-facts.spec.ts",
    "deal-chat-idempotency.spec.ts",
    "catalog-mobile-chrome.spec.ts",
    "deal-document-reflow.spec.ts",
    "messages-hydration.spec.ts",
    "calendar-day-readability.spec.ts",
    "public-profile-retry.spec.ts",
    "event-focus-bottom-nav.spec.ts",
    "support-session-restore-error.spec.ts",
    "support-ticket-list-read-error.spec.ts",
    "cabinet-focus-bottom-nav.spec.ts",
  ],
});
