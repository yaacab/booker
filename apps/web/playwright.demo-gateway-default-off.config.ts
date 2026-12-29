import { defineConfig } from "@playwright/test";
import isolated from "./playwright.support-isolated.config";

// The inherited guard requires two distinct explicit loopback HTTP URLs,
 // test runtime and a scratch SQLite database. Never enable the demo flag.
if (![undefined,"0"].includes(process.env.BOOKER_DEMO_GATEWAY) ||
    ![undefined,"0"].includes(process.env.NEXT_PUBLIC_DEMO_CABINETS)) {
  throw new Error("Default-off demo gate requires disabled demo flags");
}
export default defineConfig(isolated,{
 testMatch:["demo-gateway-default-off.spec.ts"],
 globalSetup:"./e2e/demo-gateway-default-off-setup.ts",
 use:{trace:"off",screenshot:"off",video:"off"},
});
