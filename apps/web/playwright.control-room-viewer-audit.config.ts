import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

export default defineConfig(isolated, {
  testMatch: "control-room-viewer-boundary.spec.ts",
});
