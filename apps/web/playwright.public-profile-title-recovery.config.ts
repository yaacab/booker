import { defineConfig, devices } from "@playwright/test";

const apiUrl = new URL(process.env.BOOKER_API_URL ?? "http://invalid");
const webUrl = new URL(process.env.BOOKER_E2E_WEB_URL ?? "http://invalid");
const metadataUrl = new URL(process.env.BOOKER_E2E_METADATA_ORIGIN ?? "http://invalid");
const databaseUrl = process.env.BOOKER_DATABASE_URL ?? "";
const tokenCache = process.env.BOOKER_E2E_TOKEN_CACHE ?? "";
const uploadDir = process.env.BOOKER_UPLOAD_DIR ?? "";
const nextDistDir = process.env.BOOKER_E2E_NEXT_DIST_DIR ?? "";
const productionBuild = process.env.BOOKER_E2E_WEB_MODE === "production";

function isolatedPort(url: URL, name: string): number {
  const port = Number(url.port);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535
  ) {
    throw new Error(`Public-profile title E2E requires ${name} on a loopback HTTP port`);
  }
  return port;
}

const apiPort = isolatedPort(apiUrl, "API");
const webPort = isolatedPort(webUrl, "web");
const metadataPort = isolatedPort(metadataUrl, "metadata proxy");
const isolatedBuild = /^\.next-e2e-[a-zA-Z0-9_-]+$/.test(nextDistDir) ||
  (productionBuild && nextDistDir === ".next");

if (
  new Set([apiPort, webPort, metadataPort]).size !== 3 ||
  !databaseUrl.startsWith("sqlite:////tmp/") ||
  !tokenCache.startsWith("/tmp/") ||
  !uploadDir.startsWith("/tmp/") ||
  !isolatedBuild ||
  process.env.BOOKER_RUNTIME_ENV !== "test" ||
  process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
  process.env.BOOKER_CORS_ORIGINS !== webUrl.origin
) {
  throw new Error("Public-profile title E2E requires isolated test DB, uploads, cache, build, and CORS origin");
}

export default defineConfig({
  testDir: "./e2e",
  // This race regression is intentionally owned by this explicit, isolated suite.
  // Keep the failure proxy on a distinct loopback port and never use a real API host.
  testMatch: "public-profile-title-recovery.spec.ts",
  globalSetup: "./e2e/global-setup.ts",
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  webServer: [
    {
      command: `cd ../api && .venv/bin/python -m uvicorn booker_api.main:app --host 127.0.0.1 --port ${apiPort}`,
      url: `${apiUrl.origin}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: productionBuild
        ? `npm run start -- --hostname 127.0.0.1 --port ${webPort}`
        : `npm run dev -- --hostname 127.0.0.1 --port ${webPort}`,
      url: webUrl.origin,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_API_URL: apiUrl.origin,
        BOOKER_INTERNAL_API_URL: metadataUrl.origin,
      },
    },
  ],
  use: { baseURL: webUrl.origin, ...devices["Desktop Chrome"] },
});
