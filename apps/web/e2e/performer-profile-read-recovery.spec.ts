import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, injectSession, login, postJson, register } from "./helpers";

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
          publication_enabled: artist === artists[2], publication_eligible: artist === artists[2],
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

test("public portfolio actions require explicit selected-profile public eligibility", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(90_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  const owner = await login(request, DEMO_ACCOUNTS.artist);
  // Shared guarded suite can create more artist workspaces for this demo owner.
  // Locate the exact seeded public profile, never assume the first organization.
  const candidates = (await fetchMe(request, owner.token)).organizations.filter(o => o.kind === "artist" && o.role === "owner");
  const targets = await Promise.all(candidates.map(async org => ({
    org,
    items: (await getJson<{ items: { resource_id: string; label: string }[] }>(request, `/organizations/${org.id}/calendar-targets`, owner.token, org.id)).items,
  })));
  const matches = targets.flatMap(({ org, items }) => items.filter(item => item.label === "DJ Nova").map(published => ({ org, published })));
  expect(matches).toHaveLength(1);
  const { org, published } = matches[0];
  const publishedPath = `/artists/${published.resource_id}`;
  const readProfile = (path: string) => getJson<{ id: string; publication_enabled: boolean; publication_eligible: boolean; tariffs: unknown[] }>(request, path, owner.token, org.id);
  const publishedBefore = await readProfile(publishedPath);
  expect(publishedBefore).toMatchObject({ publication_enabled: true, publication_eligible: true });
  expect((await request.get(API_BASE + publishedPath)).status()).toBe(200);

  const draft = await postJson<{ id: string; name: string }>(request, "/artists", owner.token,
    { organization_id: org.id, name: "E2E частный профиль", category: "dj", city: "Москва" }, org.id);
  const tariff = await postJson<{ id: string }>(request, `/artists/${draft.id}/tariffs`, owner.token,
    { title: "Демо тариф", honorarium_rub: 30000, public_package: { version: 1, artist: { sets: 2 } } }, org.id);
  const draftPath = `/artists/${draft.id}`;
  const draftBefore = await readProfile(draftPath);
  expect(draftBefore).toMatchObject({ publication_enabled: false, publication_eligible: false });
  expect((await request.get(API_BASE + draftPath)).status()).toBe(404);
  const viewer = await register(request, `e2e-public-links-viewer-${Date.now()}@booker.test`, "E2E Наблюдатель");
  await postJson(request, `/orgs/${org.id}/members`, owner.token, { user_id: viewer.user_id, role: "viewer" }, org.id);
  expect((await fetchMe(request, viewer.token)).organizations.find(o => o.id === org.id)?.role).toBe("viewer");

  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) for (const role of ["owner", "viewer"] as const) {
    const context = await browser.newContext({ baseURL, viewport, reducedMotion: "reduce", serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    let mode: "actual" | "unknown" | "failed" = "actual";
    let writes = 0;
    try {
      await context.route(u => u.protocol === "http:" || u.protocol === "https:", async route => {
        const req = route.request(), u = new URL(req.url());
        if (u.origin === new URL(baseURL!).origin) return route.continue();
        if (u.origin !== new URL(API_BASE).origin) return route.abort();
        if (u.pathname === "/analytics/events" && req.method() === "POST") return route.fulfill({ status: 204, headers: { "access-control-allow-origin": new URL(baseURL!).origin } });
        if (!["GET", "OPTIONS"].includes(req.method())) { writes++; return route.abort(); }
        if (u.pathname === publishedPath && req.method() === "GET") {
          if (mode === "failed") return route.fulfill({ status: 503, json: { detail: "Synthetic profile read failure" }, headers: { "access-control-allow-origin": new URL(baseURL!).origin } });
          if (mode === "unknown") {
            const response = await route.fetch(); const data = await response.json();
            delete data.publication_eligible;
            return route.fulfill({ response, json: data });
          }
        }
        return route.continue();
      });
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", e => errors.push(e.message));
      await injectSession(page, role === "owner" ? owner.token : viewer.token, org.id);
      await page.goto("/cabinet/performer/services");
      const widget = page.locator("section.dashboard-widget", { has: page.getByRole("heading", { name: "Витрина и райдер" }) });
      const select = widget.getByTestId("performer-artist-selector").locator("select");
      const summary = widget.getByTestId("performer-portfolio-summary");
      const publicLink = widget.getByTestId("performer-public-link");
      const shareLink = widget.getByTestId("performer-share-link");
      const riderLink = widget.getByRole("link", { name: "Райдер на сайте" });
      const requireHidden = async (text: string) => {
        await expect.soft(publicLink).toHaveCount(0, { timeout: 800 });
        await expect.soft(shareLink).toHaveCount(0, { timeout: 800 });
        await expect.soft(riderLink).toHaveCount(0, { timeout: 800 });
        await expect.soft(widget.getByText(text, { exact: true })).toBeVisible({ timeout: 800 });
      };
      const requirePublished = async () => {
        await expect(summary).toContainText(published.label);
        await expect(publicLink).toHaveAttribute("href", publishedPath);
        await expect(riderLink).toHaveAttribute("href", publishedPath + "#rider");
        await expect(shareLink).toHaveAttribute("href", publishedPath + "/share");
      };
      await select.selectOption(published.resource_id); await requirePublished();
      await select.selectOption(draft.id); await expect(summary).toContainText(draft.name);
      await requireHidden("Публичная карточка пока недоступна заказчикам.");
      if (role === "owner") {
        await expect(widget.getByTestId("performer-tariff-form")).toBeVisible();
        await expect(widget.getByTestId(`performer-tariff-package-${tariff.id}`)).toBeAttached();
        await expect(widget.getByTestId(`performer-tariff-disclosure-${tariff.id}`)).toBeAttached();
        await expect(widget.getByTestId("performer-request-verification")).toBeVisible();
      } else {
        await expect(widget.getByTestId("performer-tariff-form")).toHaveCount(0);
        await expect(widget.getByTestId(`performer-tariff-package-${tariff.id}`)).toHaveCount(0);
        await expect(widget.getByTestId("performer-request-verification")).toHaveCount(0);
      }
      await page.screenshot({ path: info.outputPath(`${viewport.width}-${role}-draft.png`), fullPage: true });
      mode = "unknown"; await select.selectOption(published.resource_id);
      await expect(summary).toContainText(published.label);
      await requireHidden("Не удалось подтвердить доступность публичной карточки.");
      mode = "failed"; await page.reload();
      await expect(widget.getByRole("alert")).toBeVisible(); await expect(summary).toHaveCount(0);
      await expect(publicLink).toHaveCount(0); await expect(shareLink).toHaveCount(0); await expect(riderLink).toHaveCount(0);
      mode = "actual"; await widget.getByRole("button", { name: "Повторить загрузку витрины" }).click(); await requirePublished();
      await page.screenshot({ path: info.outputPath(`${viewport.width}-${role}-eligible.png`), fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      expect(writes).toBe(0); expect.soft(errors).toEqual([]);
    } finally { await context.close(); }
  }
  expect(await readProfile(publishedPath)).toEqual(publishedBefore);
  expect(await readProfile(draftPath)).toEqual(draftBefore);
  expect((await request.get(API_BASE + publishedPath)).status()).toBe(200);
  expect((await request.get(API_BASE + draftPath)).status()).toBe(404);
});
