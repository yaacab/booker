import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("performer profile read retry and latest selection never expose another artist's tariff", async ({ browser, baseURL }, info) => {
  test.setTimeout(60_000);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const org = { id: "same-demo-artist-org", name: "Демо-организация", kind: "artist", role: "owner" };
  const artists = ["a", "b", "c"].map(letter => ({ resource_id: `profile-fixture-${letter}`, resource_type: "artist", label: `Артист ${letter.toUpperCase()}` }));
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  let releaseB!: () => void;
  const waitB = new Promise<void>(resolve => { releaseB = resolve; });
  try {
    let failA = true;
    let delayB = false;
    let failC = false;
    let writes = 0;
    const reads: string[] = [];
    await context.addInitScript(orgId => {
      localStorage.setItem("booker.token", "synthetic-session-only");
      localStorage.setItem("booker.org", orgId);
    }, org.id);
    await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(baseURL!).origin) return route.continue();
      if (url.origin !== new URL(API_BASE).origin) return route.abort();
      const headers = { "access-control-allow-origin": new URL(baseURL!).origin, "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,POST,OPTIONS" };
      const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (route.request().method() !== "GET") {
        if (url.pathname === "/analytics/events") return reply({});
        writes++; return route.abort();
      }
      if (url.pathname === "/me") return reply({ email: "demo@booker.test", organizations: [org], active_organization_id: org.id });
      if (url.pathname.endsWith("/calendar-targets")) return reply({ items: artists });
      if (url.pathname.endsWith("/supply-completeness")) return reply({ score: 80, publication_enabled: false, missing: [] });
      const artist = artists.find(item => url.pathname === `/artists/${item.resource_id}`);
      if (artist) {
        reads.push(artist.resource_id);
        if (artist === artists[0] && failA || artist === artists[2] && failC) return reply({ detail: "synthetic read failure" }, 503);
        if (artist === artists[1] && delayB) await waitB;
        return reply({ id: artist.resource_id, name: artist.label, city: "Москва", category: "dj", verified: true, media_url: null,
          rider: {}, slots: [], tariffs: [{ id: `tariff-${artist.resource_id}`, title: `Тариф ${artist.label}`, honorarium_rub: 30000 }],
        });
      }
      return reply({ items: [] });
    });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const widget = page.locator("section.dashboard-widget", { has: page.getByRole("heading", { name: "Витрина и райдер" }) });
    const summary = widget.getByTestId("performer-portfolio-summary");
    const select = widget.getByTestId("performer-artist-selector").locator("select");
    const retry = widget.getByRole("button", { name: "Повторить загрузку витрины" });
    const tariffForm = widget.getByTestId("performer-tariff-form");
    // The separate package disclosure summary also includes the tariff title.
    // Scope the existing visible-price assertions to the legacy tariff row itself.
    const legacyTariff = (label: string) => widget.locator("ul.dashboard-list > li > span").filter({ hasText: `Тариф ${label}` });
    await page.goto("/cabinet/performer/services");
    await expect.poll(() => reads.includes(artists[0].resource_id)).toBeTruthy();
    await expect.soft(widget.getByRole("alert")).toBeVisible({ timeout: 1200 });
    await expect.soft(widget.getByText("Создайте профиль", { exact: false })).toHaveCount(0, { timeout: 1200 });
    await expect.soft(retry).toBeVisible({ timeout: 1200 });
    await expect(tariffForm).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("initial-error.png") });
    failA = false;
    if (await retry.count()) await retry.click();
    else await page.reload(); // continue baseline to reproduce stale response independently
    await expect(summary).toContainText(artists[0].label);
    await expect(tariffForm).toBeVisible();
    await expect(legacyTariff(artists[0].label)).toBeVisible();

    delayB = true;
    await select.selectOption(artists[1].resource_id);
    await expect.poll(() => reads.includes(artists[1].resource_id)).toBeTruthy();
    await expect.soft(summary).toHaveCount(0, { timeout: 1000 });
    await expect.soft(tariffForm).toHaveCount(0, { timeout: 1000 });
    await expect(select).toBeVisible();
    await select.selectOption(artists[2].resource_id);
    await expect(summary).toContainText(artists[2].label);
    await expect(select).toHaveValue(artists[2].resource_id);
    const late = page.waitForResponse(response => new URL(response.url()).pathname === `/artists/${artists[1].resource_id}`);
    releaseB(); await late;
    // Wait for the deliberately late HTTP response to be processed before observing stable UI.
    await page.waitForTimeout(350);
    await expect.soft(summary).toContainText(artists[2].label, { timeout: 1200 });
    await expect.soft(select).toHaveValue(artists[2].resource_id, { timeout: 1200 });
    await expect.soft(legacyTariff(artists[2].label)).toBeVisible({ timeout: 1200 });
    // The stale artist must be absent from both legacy rows and package summaries.
    await expect.soft(legacyTariff(artists[1].label)).toHaveCount(0, { timeout: 1200 });
    await expect.soft(widget.getByText(`Тариф ${artists[1].label}`, { exact: false })).toHaveCount(0, { timeout: 1200 });
    await expect.soft(widget.getByTestId("performer-public-link")).toHaveAttribute("href", `/artists/${artists[2].resource_id}`);
    await page.screenshot({ path: info.outputPath("late-selection.png") });

    // Selected C then fails on a fresh direct page read; recovery must retry C, not reset to A.
    failC = true;
    await page.reload();
    await expect.poll(() => reads.filter(id => id === artists[2].resource_id).length).toBeGreaterThan(1);
    await expect.soft(widget.getByRole("alert")).toBeVisible({ timeout: 1200 });
    await expect.soft(tariffForm).toHaveCount(0);
    failC = false;
    if (await retry.count()) {
      const before = reads.length;
      await retry.click();
      await expect(summary).toContainText(artists[2].label);
      expect(reads.slice(before)).toEqual([artists[2].resource_id]);
    }
    expect(writes).toBe(0);
    expect(errors).toEqual([]);
    console.log(JSON.stringify({ reads, writes, errors }));
  } finally { releaseB(); await context.close(); }
});
