import { expect, test, type Page } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, getJson, injectSession, login, postJson, register } from "./helpers";

const ready = {
  publication_enabled: false,
  publication_eligible: false,
  publication_reason_codes: ["publication_enabled"],
  publication_state_version: 0,
};
const readyText = "Все условия выполнены. Осталось включить публичную карточку.";

function publicationWidget(page: Page) {
  return page.locator("section.dashboard-widget", {
    has: page.getByRole("heading", { name: "Публикация в каталоге", exact: true }),
  });
}

test("actual complete draft can be explicitly published and removed, with no automatic writes", async ({ page, request, baseURL }) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, defaultPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== defaultPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
    !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
    !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") || !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
    process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
    (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
    !isolated(api, "8000") || !isolated(web, "3000") || api.origin === web.origin ||
    process.env.BOOKER_CORS_ORIGINS !== web.origin) throw new Error("Requires isolated synthetic SQLite fixture and disabled delivery");
  const owner = await register(request, "ready-off-" + Date.now() + "@booker.test", "Демо-владелец");
  const org = await postJson<{ id: string }>(request, "/orgs", owner.token, {
    name: "Демо готовый черновик", kind: "artist", city: "Москва",
  });
  const artist = await postJson<{ id: string }>(request, "/artists", owner.token, {
    organization_id: org.id, name: "Демо-артист готовый черновик", category: "dj", city: "Москва",
  }, org.id);
  const path = "/artists/" + artist.id, publication = path + "/publication";
  await postJson(request, path + "/tariffs", owner.token, { title: "Демо-тариф", honorarium_rub: 30000 }, org.id);
  const start = new Date(Date.now() + 45 * 86400_000);
  await postJson(request, "/slots", owner.token, {
    resource_type: "artist", resource_id: artist.id, starts_at: start.toISOString(),
    ends_at: new Date(start.getTime() + 4 * 3_600_000).toISOString(),
  }, org.id);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  await postJson(request, "/admin/verifications", admin.token, {
    target_type: "artist", target_id: artist.id, approve: true, notes: "Synthetic ready-off publication fixture",
  });
  const evidence = await request.put(API_BASE + path + "/publication-evidence", {
    headers: { Authorization: "Bearer " + owner.token, "X-Booker-Org": org.id },
    data: { media_url: "/design/puzzle-dj.png", media_source_url: "/design/puzzle-dj.png",
      media_rights_status: "owned", rights_attested: true,
      calendar_confirmed_through: new Date(Date.now() + 90 * 86400_000).toISOString() },
  });
  expect(evidence.ok()).toBe(true);
  const privateProfile = () => getJson<unknown>(request, path, owner.token, org.id);
  expect(await privateProfile()).toMatchObject(ready);
  expect((await request.get(API_BASE + path)).status()).toBe(404);

  const writes: unknown[] = [], unexpected: string[] = [];
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const req = route.request(), url = new URL(req.url());
    if (![api.origin, web.origin].includes(url.origin)) return route.abort();
    if (["GET", "OPTIONS", "HEAD"].includes(req.method())) return route.continue();
    if (url.origin === api.origin && req.method() === "PUT" && url.pathname === publication) {
      writes.push(req.postDataJSON()); return route.continue();
    }
    if (url.pathname !== "/analytics/events") unexpected.push(req.method() + " " + url.pathname);
    return route.abort();
  });
  await injectSession(page, owner.token, org.id);
  await page.goto("/cabinet/performer");
  await page.getByRole("link", { name: "К публикации", exact: true }).click();
  const widget = publicationWidget(page);
  const toggle = widget.getByTestId("performer-publication-toggle");
  await expect(widget.getByTestId("performer-publication-status")).toContainText("Публичная карточка выключена");
  await expect(toggle).toHaveText("Опубликовать в каталоге");
  expect(writes).toEqual([]);
  expect((await request.get(API_BASE + path)).status()).toBe(404);
  await expect(toggle).toBeEnabled();
  await expect(widget.getByTestId("performer-publication-status")).toContainText(readyText);
  const changed = (enabled: boolean) => page.waitForResponse(res =>
    new URL(res.url()).origin === api.origin && new URL(res.url()).pathname === publication &&
    res.request().method() === "PUT" && res.request().postDataJSON().enabled === enabled);
  const enabled = changed(true);
  await toggle.click();
  expect((await enabled).status()).toBe(200);
  await expect(toggle).toHaveText("Снять с публикации");
  await expect(widget.getByTestId("performer-publication-status")).toContainText("Публичная карточка включена");
  expect(await privateProfile()).toMatchObject({ publication_enabled: true, publication_eligible: true, publication_state_version: 1 });
  expect((await request.get(API_BASE + path)).status()).toBe(200);
  const disabled = changed(false);
  await toggle.click();
  expect((await disabled).status()).toBe(200);
  await expect(toggle).toHaveText("Опубликовать в каталоге");
  await expect(toggle).toBeEnabled();
  expect(await privateProfile()).toMatchObject({ ...ready, publication_state_version: 2 });
  expect((await request.get(API_BASE + path)).status()).toBe(404);
  expect(writes).toEqual([{ enabled: true, state_version: 0 }, { enabled: false, state_version: 1 }]);
  expect(unexpected).toEqual([]);
});

test("mocked publication read permits only exact ready-off owner/admin, not ambiguous data or weaker roles", async ({ browser, baseURL }) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1"); expect(web.hostname).toBe("127.0.0.1");
  const variants = [
    { name: "owner-ready", role: "owner", data: ready, enable: true },
    { name: "admin-ready", role: "admin", data: ready, enable: true },
    { name: "manager-ready", role: "manager", data: ready, enable: false },
    { name: "viewer-ready", role: "viewer", data: ready, enable: false },
    { name: "incomplete", role: "owner", data: { ...ready, publication_reason_codes: ["publication_enabled", "tariff"] }, enable: false },
    { name: "unknown-reason", role: "owner", data: { ...ready, publication_reason_codes: undefined }, enable: false },
    { name: "empty-reason", role: "owner", data: { ...ready, publication_reason_codes: [] }, enable: false },
    { name: "unknown-version", role: "owner", data: { ...ready, publication_state_version: undefined }, enable: false },
    { name: "invalid-version", role: "owner", data: { ...ready, publication_state_version: -1 }, enable: false },
    { name: "unknown-eligibility", role: "owner", data: { ...ready, publication_eligible: undefined }, enable: false },
    { name: "unknown-enabled", role: "owner", data: { ...ready, publication_enabled: undefined }, enable: false },
    { name: "inconsistent-eligible-off", role: "owner", data: { ...ready, publication_eligible: true }, enable: false },
    { name: "published-incomplete", role: "owner", data: { ...ready, publication_enabled: true, publication_reason_codes: ["tariff"], publication_state_version: 7 }, enable: true },
    { name: "published-manager", role: "manager", data: { ...ready, publication_enabled: true, publication_reason_codes: [], publication_state_version: 1 }, enable: false },
    { name: "published-unknown-version", role: "owner", data: { ...ready, publication_enabled: true, publication_state_version: undefined }, enable: false },
  ] as const;
  for (const variant of variants) {
    const org = { id: "publication-fixture-org", name: "Демо-организация", kind: "artist", role: variant.role };
    const artist = { resource_type: "artist", resource_id: "publication-fixture-artist", label: "Демо-артист" };
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, reducedMotion: "reduce",
      serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      let writes = 0;
      await context.addInitScript(({origin,id}) => {
        if (location.origin !== origin) return;
        localStorage.setItem("booker.token", "publication-synthetic-session");
        localStorage.setItem("booker.org", id);
      }, { origin: web.origin, id: org.id });
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== api.origin) return url.origin === web.origin ? route.continue() : route.abort();
        const headers = { "Access-Control-Allow-Origin": web.origin, "Access-Control-Allow-Headers": "authorization,content-type,x-booker-org", "Access-Control-Allow-Methods": "GET,OPTIONS" };
        const reply = (json: unknown, status = 200) => route.fulfill({ headers, json, status });
        if (req.method() === "OPTIONS") return route.fulfill({ headers, status: 204 });
        if (req.method() !== "GET") { if (url.pathname !== "/analytics/events") writes++; return route.abort(); }
        if (url.pathname === "/me") return reply({ email: "demo@example.invalid", organizations: [org], active_organization_id: org.id });
        if (url.pathname.endsWith("/calendar-targets")) return reply({ items: [artist] });
        if (url.pathname.endsWith("/supply-completeness")) return reply({ applicable: true, resource_type: "artist", resource_id: artist.resource_id, score: 88,
          eligible: false, publication_enabled: false, items: [] });
        if (url.pathname === "/artists/" + artist.resource_id) return reply({ id: artist.resource_id, name: artist.label, city: "Москва",
          category: "dj", slots: [], tariffs: [], rider: {}, ...variant.data });
        return reply({ items: [] });
      });
      const page = await context.newPage();
      await page.goto("/cabinet/performer");
      await page.locator("#publication-controls > summary").click();
      const widget = publicationWidget(page), toggle = widget.getByTestId("performer-publication-toggle");
      await expect(widget.getByTestId("performer-publication-status"), variant.name).toBeVisible();
      if (variant.role === "viewer") await expect(toggle, variant.name).toHaveCount(0);
      else if (variant.enable) await expect(toggle, variant.name).toBeEnabled();
      else await expect(toggle, variant.name).toBeDisabled();
      expect(writes, variant.name).toBe(0);
    } finally { await context.close(); }
  }
});
