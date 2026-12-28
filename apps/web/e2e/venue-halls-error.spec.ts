import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

const orgId = "venue-error-fixture-org";
const venueId = "venue-error-fixture";
const venuePath = `/venues/${venueId}`;

async function mockVenue(page: Page, role: "owner" | "viewer", empty: boolean) {
  let failHalls = true;
  let failTariffs = true;
  let mutations = 0;
  await page.addInitScript(({ orgId }) => {
    localStorage.setItem("booker.token", "synthetic-venue-error-fixture");
    localStorage.setItem("booker.org", orgId);
  }, { orgId });
  await page.route(`${API_BASE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,x-booker-org",
      "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    };
    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (pathname === "/me") {
      return reply({ email: "fixture@booker.test", organizations: [{ id: orgId, name: "Площадка для теста", kind: "venue", role }], active_organization_id: orgId });
    }
    if (pathname.endsWith("/calendar-targets")) return reply({ items: [{ resource_type: "venue", resource_id: venueId, venue_id: venueId, label: "Площадка для теста" }] });
    if (pathname.endsWith("/supply-completeness")) return reply({ applicable: false, score: 0 });
    if (pathname.startsWith(venuePath) && method !== "GET") {
      mutations++;
      return reply({ detail: "Unexpected mutation" }, 500);
    }
    if (pathname === `${venuePath}/halls`) {
      return failHalls
        ? reply({ detail: "Synthetic halls failure" }, 503)
        : reply({ items: empty ? [] : [{ id: "hall-fixture", name: "Тестовый зал", capacity: 100 }] });
    }
    if (pathname === venuePath) {
      return failTariffs
        ? reply({ detail: "Synthetic tariffs failure" }, 503)
        : reply({ tariffs: empty ? [] : [{ id: "tariff-fixture", title: "Тестовый тариф", honorarium_rub: 10000 }] });
    }
    return reply({ items: [] });
  });
  return {
    recoverHalls: () => { failHalls = false; },
    recoverTariffs: () => { failTariffs = false; },
    mutations: () => mutations,
  };
}

test("venue owner sees independent hall and tariff failures and read-only retries recover records", async ({ page }) => {
  const mock = await mockVenue(page, "owner", false);
  await page.goto("/cabinet/venue/halls");
  const panel = page.getByRole("region", { name: "Залы площадки" });
  await expect(panel.getByText("Не удалось загрузить залы", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByText("Не удалось загрузить тарифы", { exact: true })).toBeVisible();
  await expect(panel.getByText("Пока нет залов", { exact: false })).toHaveCount(0);
  await expect(panel.getByText("Тарифов пока нет.")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Добавить зал" })).toBeDisabled();
  await expect(panel.getByRole("button", { name: "Добавить тариф" })).toBeDisabled();
  mock.recoverHalls();
  await panel.getByRole("button", { name: "Повторить загрузку залов" }).click();
  await expect(panel.getByText("Тестовый зал", { exact: true })).toBeVisible();
  await expect(panel.getByText("Не удалось загрузить тарифы", { exact: true })).toBeVisible();
  mock.recoverTariffs();
  await panel.getByRole("button", { name: "Повторить загрузку тарифов" }).click();
  await expect(panel.getByText("Тестовый тариф", { exact: false })).toBeVisible();
  await expect(panel.getByRole("button", { name: "Добавить зал" })).toBeEnabled();
  await expect(panel.getByRole("button", { name: "Добавить тариф" })).toBeEnabled();
  expect(mock.mutations()).toBe(0);
});

test("venue viewer sees failures, then truthful empty states without write controls", async ({ page }) => {
  const mock = await mockVenue(page, "viewer", true);
  await page.goto("/cabinet/venue/halls");
  const panel = page.getByRole("region", { name: "Залы площадки" });
  await expect(panel.getByText("Не удалось загрузить залы", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByText("Не удалось загрузить тарифы", { exact: true })).toBeVisible();
  await expect(panel.getByText("Залы ещё не заведены.")).toHaveCount(0);
  mock.recoverHalls();
  await panel.getByRole("button", { name: "Повторить загрузку залов" }).click();
  await expect(panel.getByText("Залы ещё не заведены.")).toBeVisible();
  await expect(panel.getByText("Не удалось загрузить тарифы", { exact: true })).toBeVisible();
  mock.recoverTariffs();
  await panel.getByRole("button", { name: "Повторить загрузку тарифов" }).click();
  await expect(panel.getByText("Тарифов пока нет.")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Добавить зал" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Добавить тариф" })).toHaveCount(0);
  expect(mock.mutations()).toBe(0);
});

for (const [role, width] of [["owner", 320], ["viewer", 1440]] as const) {
  test(`venue no-hall review ${role}, ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    const mock = await mockVenue(page, role, true);
    mock.recoverHalls();
    mock.recoverTariffs();
    await page.goto("/cabinet/venue/halls");
    const panel = page.getByRole("region", { name: "Залы площадки" });
    await expect(panel.getByText(role === "owner" ? "Пока нет залов — добавьте первый ниже." : "Залы ещё не заведены.", { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(panel.getByText("Тарифов пока нет.")).toBeVisible();
    if (role === "owner") await expect(panel.getByRole("button", { name: "Добавить зал" })).toBeEnabled();
    else await expect(panel.getByRole("button", { name: "Добавить зал" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath(`${role}-${width}-no-halls.png`), fullPage: true });
    expect(mock.mutations()).toBe(0);
  });
}
