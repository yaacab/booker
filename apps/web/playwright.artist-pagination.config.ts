import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

export default defineConfig(isolated, {
  testMatch: "artist-pagination.spec.ts",
});
