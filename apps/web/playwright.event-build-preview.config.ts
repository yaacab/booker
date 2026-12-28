import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

export default defineConfig(isolated,{testMatch:["event-build-preview-ui.spec.ts","event-build-preview-gate.spec.ts"]});
