import { expect, test, type Page } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login, register } from "./helpers";
import { randomUUID } from "node:crypto";

const orgId = "venue-profile-read-org";
const venueId = "venue-profile-read-fixture";

async function mockProfile(page: Page, role: "owner" | "viewer") {
  let recover = false;
  let writes = 0;
  await page.addInitScript(({ orgId }) => {
    localStorage.setItem("booker.token", "synthetic-venue-profile-read");
    localStorage.setItem("booker.org", orgId);
  }, { orgId });
  await page.route(`${API_BASE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,x-booker-org",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    };
    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (method !== "GET" && pathname !== "/analytics/events") {
      writes++;
      return reply({ detail: "Unexpected mutation" }, 500);
    }
    if (pathname === "/me") {
      return reply({ email: "fixture@booker.test", organizations: [{ id: orgId, name: "Площадка для теста", kind: "venue", role }], active_organization_id: orgId });
    }
    if (pathname.endsWith("/calendar-targets")) return reply({ items: [{ resource_type: "venue", resource_id: venueId, venue_id: venueId, label: "Площадка для теста" }] });
    if (pathname.endsWith("/supply-completeness")) return reply({ applicable: false, score: 0 });
    if (pathname.endsWith("/reputation")) return reply({ review_count: 0, show_rating: false });
    if (pathname === `/venues/${venueId}`) {
      return recover
        ? reply({
            id: venueId, name: "Площадка для теста", city: "Москва", verified: false,
            photos: [{ id: "fixture-photo", url: "/design/puzzle-venue.png", rights_status: "owned" }],
            publication_enabled: false, publication_eligible: false, publication_state_version: 1,
            publication_reason_codes: ["calendar_30d"],
          })
        : reply({ detail: "Synthetic profile failure" }, 503);
    }
    return reply({ items: [] });
  });
  return { recover: () => { recover = true; }, writes: () => writes };
}

for (const role of ["owner", "viewer"] as const) {
  test(`venue ${role} sees profile read failure in both widgets and retries without writing`, async ({ page }) => {
    const fixture = await mockProfile(page, role);
    await page.goto("/cabinet/venue");
    const photos = page.getByRole("region", { name: "Фото площадки" });
    const publication = page.getByRole("region", { name: "Публикация в каталоге" });
    for (const widget of [photos, publication]) {
      await expect(widget.getByRole("alert")).toContainText("Не удалось загрузить площадку", { timeout: 15_000 });
      await expect(widget.getByText("Сначала создайте площадку.")).toHaveCount(0);
    }
    await expect(photos.getByTestId("venue-photos-form")).toHaveCount(0);
    await expect(publication.getByTestId("venue-publication-toggle")).toHaveCount(0);
    fixture.recover();
    await photos.getByRole("button", { name: "Повторить загрузку площадки" }).click();
    await expect(photos.getByTestId("venue-photos-list")).toContainText("/design/puzzle-venue.png");
    await expect(photos.getByRole("alert")).toHaveCount(0);
    await expect(publication.getByRole("alert")).toContainText("Не удалось загрузить площадку");
    await publication.getByRole("button", { name: "Повторить загрузку площадки" }).click();
    await expect(publication.getByTestId("venue-publication-status")).toContainText("Публичная карточка выключена");
    await expect(publication.getByText("Подтвердите календарь минимум на 30 дней", { exact: false })).toBeVisible();
    await expect(publication.getByRole("alert")).toHaveCount(0);
    if (role === "owner") {
      await expect(photos.getByRole("button", { name: "Сохранить фото" })).toBeEnabled();
      await expect(publication.getByTestId("venue-publication-evidence-form")).toBeVisible();
      await expect(publication.getByTestId("venue-publication-toggle")).toBeDisabled();
    } else {
      await expect(photos.getByTestId("venue-photos-form")).toHaveCount(0);
      await expect(publication.getByTestId("venue-publication-evidence-form")).toHaveCount(0);
      await expect(publication.getByTestId("venue-publication-toggle")).toHaveCount(0);
    }
    expect(fixture.writes()).toBe(0);
  });
}

for (const late of [false, true]) test(`venue profile data and controls cannot cross an in-place target rebind (${late ? "late response" : "loaded profile"})`, async ({ page }) => {
  const nextVenueId = "venue-profile-next-fixture";
  let activeVenueId = venueId;
  let delayOld = false;
  let pendingOld = 0;
  let pendingNext = 0;
  let hallWrites = 0;
  let profileWrites = 0;
  let releaseOld!: () => void;
  let releaseNext!: () => void;
  const oldGate = new Promise<void>((resolve) => { releaseOld = resolve; });
  const nextGate = new Promise<void>((resolve) => { releaseNext = resolve; });
  await page.addInitScript(({ orgId }) => {
    localStorage.setItem("booker.token", "synthetic-venue-profile-rebind");
    localStorage.setItem("booker.org", orgId);
  }, { orgId });
  await page.route(`${API_BASE}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const method = route.request().method();
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,x-booker-org",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
    };
    if (method === "OPTIONS") {
      await route.fulfill({ status: 204, headers });
      return;
    }
    const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
    if (method === "POST" && pathname === `/venues/${activeVenueId}/halls`) {
      hallWrites++;
      activeVenueId = nextVenueId;
      return reply({ id: "synthetic-no-real-hall" });
    }
    if (method !== "GET" && pathname !== "/analytics/events") {
      profileWrites++;
      return reply({ detail: "Unexpected mutation" }, 500);
    }
    if (pathname === "/me") {
      return reply({ email: "fixture@booker.test", organizations: [{ id: orgId, name: "Площадка для теста", kind: "venue", role: "owner" }], active_organization_id: orgId });
    }
    if (pathname.endsWith("/calendar-targets")) return reply({ items: [{ resource_type: "venue", resource_id: activeVenueId, venue_id: activeVenueId, label: "Площадка для теста" }] });
    if (pathname.endsWith("/supply-completeness")) return reply({ applicable: false, score: 0 });
    if (pathname.endsWith("/reputation")) return reply({ review_count: 0, show_rating: false });
    if (pathname === `/venues/${venueId}` && !delayOld) return reply({ detail: "Synthetic profile failure" }, 503);
    if (pathname === `/venues/${venueId}` || pathname === `/venues/${nextVenueId}`) {
      const old = pathname.endsWith(venueId);
      if (old) { pendingOld++; await oldGate; }
      else { pendingNext++; await nextGate; }
      return reply({
        id: old ? venueId : nextVenueId,
        name: "Площадка для теста", city: "Москва", verified: false,
        photos: [{ id: "fixture-photo", url: old ? "/design/old-fixture.png" : "/design/new-fixture.png", rights_status: "owned" }],
        publication_enabled: old, publication_eligible: old, publication_state_version: old ? 1 : 2,
        publication_reason_codes: old ? [] : ["calendar_30d"],
      });
    }
    return reply({ items: [] });
  });
  const photos = page.getByRole("region", { name: "Фото площадки" });
  const publication = page.getByRole("region", { name: "Публикация в каталоге" });
  try {
    await page.goto("/cabinet/venue");
    await expect(photos.getByRole("alert")).toBeVisible({ timeout: 15_000 });
    await expect(publication.getByRole("alert")).toBeVisible();
    delayOld = true;
    if (late) {
      await photos.getByRole("button", { name: "Повторить загрузку площадки" }).click();
      await expect.poll(() => pendingOld).toBeGreaterThan(0);
    } else {
      await publication.getByRole("button", { name: "Повторить загрузку площадки" }).click();
      await expect.poll(() => pendingOld).toBeGreaterThan(0);
      releaseOld();
      await expect(publication.getByTestId("venue-publication-status")).toContainText("Публичная карточка включена");
      await photos.getByRole("button", { name: "Повторить загрузку площадки" }).click();
      await expect(photos.getByTestId("venue-photos-list")).toContainText("/design/old-fixture.png");
    }

    // The existing onChanged callback reruns calendar-targets; only this mock hall POST changes the target.
    const halls = page.getByRole("region", { name: "Залы", exact: true });
    await halls.getByRole("textbox", { name: "Новый зал" }).fill("Синтетический зал");
    await halls.getByRole("button", { name: "Добавить зал" }).click();
    await expect.poll(() => pendingNext).toBeGreaterThanOrEqual(2);
    await expect(photos.getByTestId("venue-photos-list")).toHaveCount(0);
    await expect(photos.getByTestId("venue-photos-form")).toHaveCount(0);
    await expect(publication.getByTestId("venue-publication-toggle")).toHaveCount(0);
    await expect(photos.getByText("Загружаем фото…")).toBeVisible();
    await expect(publication.getByText("Проверяем готовность…")).toBeVisible();
    releaseNext();
    await expect(photos.getByTestId("venue-photos-list")).toContainText("/design/new-fixture.png");
    await expect(publication.getByTestId("venue-publication-status")).toContainText("Публичная карточка выключена");
    await expect(publication.getByTestId("venue-publication-toggle")).toBeDisabled();
    if (late) {
      const oldResponse = page.waitForResponse((response) => new URL(response.url()).pathname === `/venues/${venueId}` && response.status() === 200);
      releaseOld();
      await (await oldResponse).finished();
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await expect(photos.getByTestId("venue-photos-list")).toContainText("/design/new-fixture.png");
    }
    await page.evaluate(() => {
      localStorage.setItem("booker.org", "other-synthetic-org");
      window.dispatchEvent(new StorageEvent("storage", { key: "booker.org" }));
    });
    for (const widget of [photos, publication]) {
      await expect(widget.getByRole("alert")).toContainText("Рабочее пространство изменилось");
    }
    await expect(photos.getByTestId("venue-photos-form")).toHaveCount(0);
    await expect(publication.getByTestId("venue-publication-toggle")).toHaveCount(0);
    expect(hallWrites).toBe(1);
    expect(profileWrites).toBe(0);
  } finally {
    releaseOld();
    releaseNext();
  }
});

test("ready but unpublished venue enables only real organization owner/admin, without publication", async ({ browser, request, baseURL }) => {
  test.setTimeout(120_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, ordinaryPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== ordinaryPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") || !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" ||
      (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isolated(api, "8000") || !isolated(web, "3000") || api.origin === web.origin || process.env.BOOKER_CORS_ORIGINS !== web.origin)
    throw new Error("Venue publication readiness requires isolated loopback test SQLite and disabled delivery");
  const owner = await login(request, DEMO_ACCOUNTS.venue);
  const verifier = await login(request, DEMO_ACCOUNTS.admin);
  const org = await request.post(`${API_BASE}/orgs`, { headers: { Authorization: `Bearer ${owner.token}` }, data: {
    name: "Синтетическая готовая площадка", kind: "venue", city: "Москва", confirm_another_workspace: true,
  } });
  await expect(org).toBeOK();
  const orgId = (await org.json()).id;
  const headers = { Authorization: `Bearer ${owner.token}`, "X-Booker-Org": orgId };
  const create = await request.post(`${API_BASE}/venues`, { headers, data: { organization_id: orgId, name: "Синтетический зал готовности", city: "Москва", capacity: 80 } });
  await expect(create).toBeOK();
  const venue = await create.json();
  const profile = `/venues/${venue.id}`;
  const start = new Date(Date.now() + 45 * 86_400_000);
  for (const response of [
    await request.post(`${API_BASE}${profile}/tariffs`, { headers, data: { title: "Синтетическая аренда", honorarium_rub: 80000 } }),
    await request.post(`${API_BASE}/slots`, { headers, data: { resource_type: "hall", resource_id: venue.hall_id, starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 4 * 3600000).toISOString() } }),
    await request.post(`${API_BASE}/admin/verifications`, { headers: { Authorization: `Bearer ${verifier.token}` }, data: { target_type: "venue", target_id: venue.id, approve: true, notes: "Isolated synthetic ready-off fixture" } }),
    await request.put(`${API_BASE}${profile}/photos`, { headers, data: { photo_url: "/design/puzzle-venue.png", photo_source_url: "/design/puzzle-venue.png", photo_rights_status: "owned", rights_attested: true, sort_order: 0 } }),
    await request.put(`${API_BASE}${profile}/publication-evidence`, { headers, data: { calendar_confirmed_through: new Date(Date.now() + 90 * 86400000).toISOString() } }),
  ]) await expect(response).toBeOK();
  const before = await request.get(`${API_BASE}${profile}`, { headers });
  await expect(before).toBeOK();
  const privateState = await before.json();
  expect(privateState).toMatchObject({ publication_enabled: false, publication_eligible: false, publication_state_version: 0, publication_reason_codes: ["publication_enabled"] });
  expect((await request.get(`${API_BASE}${profile}`)).status()).toBe(404);

  for (const role of ["owner", "admin", "manager", "viewer"] as const) {
    let user = owner;
    if (role !== "owner") {
      user = await register(request, `ready-off-${role}-${randomUUID()}@booker.test`, "Участник синтетической площадки");
      const member = await request.post(`${API_BASE}/orgs/${orgId}/members`, { headers, data: { user_id: user.user_id, role } });
      await expect(member).toBeOK();
    }
    expect((await fetchMe(request, user.token)).organizations.find(o => o.id === orgId)?.role).toBe(role);
    const ctx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      const page = await ctx.newPage();
      const writes: string[] = [];
      await ctx.route(u => u.protocol === "http:" || u.protocol === "https:", async route => {
        const req = route.request(), u = new URL(req.url());
        if (u.origin !== api.origin && u.origin !== web.origin) return route.abort();
        if (req.method() === "GET" || req.method() === "OPTIONS" || req.method() === "HEAD") return route.continue();
        if (u.pathname.endsWith("/analytics/events")) return route.fulfill({ status: 204, headers: { "access-control-allow-origin": web.origin } });
        writes.push(`${req.method()} ${u.pathname}`);
        return route.abort();
      });
      await injectSession(page, user.token, orgId);
      await page.goto("/cabinet/venue");
      const widget = page.getByRole("region", { name: "Публикация в каталоге" });
      await expect(widget.getByTestId("venue-publication-status")).toContainText("Публичная карточка выключена");
      const toggle = widget.getByTestId("venue-publication-toggle");
      if (role === "owner" || role === "admin") {
        await expect(toggle).toBeEnabled();
        await expect(widget.getByTestId("venue-publication-status")).toContainText("Все условия выполнены");
      } else if (role === "manager") {
        await expect(toggle).toBeDisabled();
      } else await expect(toggle).toHaveCount(0);
      expect(writes).toEqual([]);
    } finally { await ctx.close(); }
  }
  const after = await request.get(`${API_BASE}${profile}`, { headers });
  await expect(after).toBeOK();
  expect(await after.json()).toMatchObject({ publication_enabled: false, publication_eligible: false, publication_state_version: 0, publication_reason_codes: ["publication_enabled"] });
  expect((await request.get(`${API_BASE}${profile}`)).status()).toBe(404);
});

test("venue publication toggle stays fail-closed for incomplete or unknown readiness and allows explicit withdrawal", async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const exactReady = { publication_enabled: false, publication_eligible: false, publication_state_version: 1, publication_reason_codes: ["publication_enabled"] };
  const variants: { name: string; projection: Record<string, unknown>; canToggle: boolean }[] = [
    { name: "incomplete", projection: { ...exactReady, publication_reason_codes: ["publication_enabled", "calendar_entries"] }, canToggle: false },
    { name: "unknown-reason", projection: { ...exactReady, publication_reason_codes: ["publication_enabled", "future_unknown_gate"] }, canToggle: false },
    { name: "missing-reasons", projection: { ...exactReady, publication_reason_codes: undefined }, canToggle: false },
    { name: "malformed-reasons", projection: { ...exactReady, publication_reason_codes: "publication_enabled" }, canToggle: false },
    { name: "empty-reasons", projection: { ...exactReady, publication_reason_codes: [] }, canToggle: false },
    { name: "missing-version", projection: { ...exactReady, publication_state_version: undefined }, canToggle: false },
    { name: "invalid-version", projection: { ...exactReady, publication_state_version: -1 }, canToggle: false },
    { name: "missing-enable", projection: { ...exactReady, publication_enabled: undefined }, canToggle: false },
    { name: "missing-eligible", projection: { ...exactReady, publication_eligible: undefined }, canToggle: false },
    { name: "inconsistent-eligible", projection: { ...exactReady, publication_eligible: true }, canToggle: false },
    { name: "published-missing-version", projection: { publication_enabled: true, publication_eligible: false, publication_reason_codes: ["calendar_30d"] }, canToggle: false },
    { name: "published-but-ineligible", projection: { publication_enabled: true, publication_eligible: false, publication_state_version: 2, publication_reason_codes: ["calendar_30d"] }, canToggle: true },
  ];
  let projection: Record<string, unknown> = {};
  let writes = 0;
  await page.addInitScript(({ orgId }) => {
    localStorage.setItem("booker.token", "synthetic-venue-readiness");
    localStorage.setItem("booker.org", orgId);
  }, { orgId });
  await page.route(u => u.protocol === "http:" || u.protocol === "https:", async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== new URL(API_BASE).origin) {
      if (u.origin === new URL(baseURL!).origin && req.method() === "GET") return route.continue();
      return route.abort();
    }
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
    const reply = (json: unknown) => route.fulfill({ status: 200, headers, json });
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (u.pathname.endsWith("/analytics/events")) return route.fulfill({ status: 204, headers });
    if (req.method() !== "GET") { writes++; return route.abort(); }
    if (u.pathname === "/me") return reply({ email: "fixture@booker.test", organizations: [{ id: orgId, name: "Синтетическая площадка", kind: "venue", role: "owner" }], active_organization_id: orgId });
    if (u.pathname.endsWith("/calendar-targets")) return reply({ items: [{ resource_type: "venue", resource_id: venueId, venue_id: venueId, label: "Синтетическая площадка" }] });
    if (u.pathname.endsWith("/supply-completeness")) return reply({ applicable: false, score: 0 });
    if (u.pathname.endsWith("/reputation")) return reply({ review_count: 0, show_rating: false });
    if (u.pathname === `/venues/${venueId}`) return reply({ id: venueId, name: "Синтетическая площадка", city: "Москва", verified: true, photos: [], ...projection });
    return reply({ items: [] });
  });
  for (const item of variants) {
    await test.step(item.name, async () => {
      projection = item.projection;
      await page.goto("/cabinet/venue");
      const toggle = page.getByTestId("venue-publication-toggle");
      await expect(toggle).toBeVisible();
      if (item.canToggle) {
        await expect(toggle).toBeEnabled();
        await expect(toggle).toContainText("Снять с публикации");
      } else await expect(toggle).toBeDisabled();
    });
  }
  expect(writes).toBe(0);
});
