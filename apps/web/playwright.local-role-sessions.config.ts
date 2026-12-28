import { defineConfig } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import isolated from "./playwright.support-isolated.config";

const directory = process.env.BOOKER_ROLE_SESSION_PROOF_DIR ?? "";
const stat = directory ? fs.lstatSync(directory) : null;
const accidentalFlags = process.env.BOOKER_RETIRED_GATEWAY_MISCONFIG_PROOF === "1";
const expectedFlag = accidentalFlags ? "1" : "0";
if (process.env.BOOKER_LOCAL_ROLE_SESSION_PROOF !== "1" ||
    !/^\/tmp\/booker-role-sessions-[a-zA-Z0-9]+$/.test(directory) ||
    !stat?.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== 0o700 ||
    stat.uid !== process.getuid?.() ||
    process.env.BOOKER_DATABASE_URL !== "sqlite:///" + path.join(directory, "app.sqlite") ||
    process.env.BOOKER_UPLOAD_DIR !== path.join(directory,"uploads") ||
    process.env.BOOKER_E2E_TOKEN_CACHE !== path.join(directory,"unused-cache.json") ||
    process.env.BOOKER_PAYMENT_PROVIDER !== "stub" ||
    ["EMAIL","SMS","PUSH"].some(channel=>process.env[`BOOKER_${channel}_PROVIDER`] !== "disabled") ||
    process.env.BOOKER_DEMO_GATEWAY !== expectedFlag ||
    process.env.NEXT_PUBLIC_DEMO_CABINETS !== expectedFlag) {
  throw new Error("Local role proof requires a private fresh synthetic test directory, proof flags and disabled channels");
}
export default defineConfig(isolated,{
 testMatch:["local-role-sessions.spec.ts","demo-gateway-default-off.spec.ts"],
 globalSetup:"./e2e/local-role-sessions-setup.ts",
 use:{trace:"off",screenshot:"off",video:"off"},
});
