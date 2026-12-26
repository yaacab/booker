import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const draft = {
  title: "Синтетическая проверка повторной отправки", kind: "Свадьба", city: "Москва",
  date: new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10),
  startsAt: "17:00", endsAt: "23:00", guests: 80,
  talentIds: ["a1"], requirements: [], version: 9,
};

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`V5 submit error is readable and never covers retry (${viewport.width}px)`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const api = new URL(API_BASE);
    if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
        api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.port === "8000") {
      throw new Error("Studio retry requires isolated synthetic loopback API");
    }
    let attempts = 0;
    await page.route("https://**", (route) => route.abort());
    await page.route((url) => url.origin === api.origin, async (route) => {
      const path = new URL(route.request().url()).pathname;
      const method = route.request().method();
      const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org,idempotency-key", "access-control-allow-methods": "GET,POST,OPTIONS" };
      if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
      const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
      if (path === "/health") return reply({ ok: true, event_create_idempotency_v1: true });
      if (path === "/me") return reply({ id: "actor", email: "fixture@booker.test", organizations: [{ id: "org-fixture", kind: "customer", role: "owner", name: "Fixture" }], active_organization_id: "org-fixture" });
      if (path === "/catalog/search") return reply({ items: [{ id: "a1", name: "Synthetic artist", city: "Москва", category: "dj" }], venues: [] });
      if (path === "/events" && method === "POST") {
        attempts++;
        return reply({ detail: "synthetic unavailable" }, 503);
      }
      // Do not perform any server-side mutations in this visual regression.
      return reply({ items: [] });
    });
    await page.addInitScript((fixture) => {
      localStorage.setItem("booker.token", "synthetic-customer");
      localStorage.setItem("booker.org", "org-fixture");
      localStorage.setItem("booker.eventStudioMapDraft", JSON.stringify({ draft: fixture, savedAt: new Date().toISOString() }));
    }, draft);
    await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
    await expect(page.getByLabel("Название события")).toHaveValue(draft.title, { timeout: 15_000 });
    const button = page.getByRole("button", { name: "Отправить заявку" });
    await button.click();
    const alert = page.getByRole("alert").filter({ hasText: "Не удалось подтвердить создание события" });
    await expect(alert).toBeVisible({ timeout: 15_000 });
    expect(attempts).toBe(1);
    await expect(button).toBeEnabled();
    await button.scrollIntoViewIfNeeded();
    const geometry = await button.evaluate((submit) => {
      const notice = document.querySelector<HTMLElement>(".v5-alert")!;
      const a = notice.getBoundingClientRect(), b = submit.getBoundingClientRect();
      const overlap = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return { overlap, hitTarget: !!hit && submit.contains(hit), alertInViewport: a.top < innerHeight && a.bottom > 0 };
    });
    expect(geometry).toEqual({ overlap: false, hitTarget: true, alertInViewport: true });
    await button.click();
    await expect.poll(() => attempts).toBe(2);
    await expect(alert).toBeVisible();
    await expect(page).toHaveURL(/\/events\/new/);
  });
}
