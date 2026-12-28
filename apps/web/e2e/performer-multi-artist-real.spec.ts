import { expect, test, type APIResponse, type Response } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

async function successful(response: APIResponse, label: string) {
  expect(response.ok(), `${label}: HTTP ${response.status()}`).toBe(true);
  return response.json();
}

test("real same-workspace artists have stable selection and exact private tariff consent scope", async ({ page, request, baseURL }, info) => {
  test.setTimeout(120_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, ordinaryPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== ordinaryPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") ||
      !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isolated(api, "8000") || !isolated(web, "3000") || api.origin === web.origin ||
      process.env.BOOKER_CORS_ORIGINS !== web.origin) throw new Error("Multi-artist fixture requires isolated loopback test SQLite and disabled delivery");

  const owner = await login(request, DEMO_ACCOUNTS.artist);
  const outsider = await login(request, DEMO_ACCOUNTS.customer);
  const org = await successful(await request.post(`${API_BASE}/orgs`, {
    headers: { Authorization: `Bearer ${owner.token}` },
    data: { name: "Synthetic multi-artist workspace", kind: "artist", city: "Москва", confirm_another_workspace: true },
  }), "create isolated synthetic workspace");
  expect((await fetchMe(request, owner.token)).organizations.find(item => item.id === org.id)).toMatchObject({ kind: "artist", role: "owner" });
  const headers = { Authorization: `Bearer ${owner.token}`, "X-Booker-Org": org.id };
  const created: { id: string; name: string }[] = [];
  for (const name of ["Synthetic profile one", "Synthetic profile two"]) {
    created.push(await successful(await request.post(`${API_BASE}/artists`, { headers, data: {
      organization_id: org.id, name, category: "dj", city: "Москва",
    } }), "create same-workspace artist"));
  }
  // Backend establishes stable ID order, not an invented primary artist or timestamp.
  const [a, b] = created.sort((left, right) => left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  const targets = created.map(item => ({ resource_type: "artist", resource_id: item.id, label: item.name }));
  const targetPath = `/organizations/${org.id}/calendar-targets`;
  const getTargets = async () => successful(await request.get(`${API_BASE}${targetPath}`, { headers }), "read both exact artists");
  expect((await getTargets()).items).toEqual(targets);
  for (const profile of [a, b]) {
    const title = profile === a ? "Синтетический тариф A" : "Синтетический тариф B";
    const tariff = await successful(await request.post(`${API_BASE}/artists/${profile.id}/tariffs`, { headers, data: {
      title, honorarium_rub: profile === a ? 30000 : 40000, public_package: { version: 1, artist: { sets: profile === a ? 1 : 7 } },
    } }), "create private tariff");
    Object.assign(profile, { tariffId: tariff.id });
  }
  const ta = (a as typeof a & { tariffId: string }).tariffId;
  const tb = (b as typeof b & { tariffId: string }).tariffId;
  const aPath = `/artists/${a.id}`, bPath = `/artists/${b.id}`;
  const tariffPath = `${bPath}/tariffs/${tb}`, disclosurePath = `${tariffPath}/package-disclosure`;
  const aDisclosurePath = `${aPath}/tariffs/${ta}/package-disclosure`;
  const readPrivate = async (path: string) => {
    const res = await request.get(`${API_BASE}${path}`, { headers });
    expect(res.headers()["cache-control"]).toContain("no-store");
    return successful(res, "read private profile");
  };
  const readPreview = async (path: string) => {
    const res = await request.get(`${API_BASE}${path}`, { headers });
    expect(res.headers()["cache-control"]).toContain("no-store");
    return successful(res, "read private preview");
  };
  // Distinct real readiness: B has a future open slot; A has none. Neither
  // profile is published, and a private package is not a readiness input.
  const startsAt = new Date(Date.now() + 45 * 86_400_000);
  await successful(await request.post(`${API_BASE}/slots`, { headers, data: {
    resource_type: "artist", resource_id: b.id, starts_at: startsAt.toISOString(),
    ends_at: new Date(startsAt.getTime() + 3_600_000).toISOString(),
  } }), "add a synthetic calendar entry only to B");
  const originalA = await readPrivate(aPath), originalAPreview = await readPreview(aDisclosurePath);
  expect(originalA.tariffs).toEqual([{ id: ta, title: "Синтетический тариф A", honorarium_rub: 30000, public_package: { version: 1, artist: { sets: 1 } } }]);
  expect(originalAPreview.enabled).toBe(false);
  // No publication mutation is needed to use or review private package data.
  const assertNoPublication = async () => {
    for (const profilePath of [aPath, bPath]) {
      const res = await request.get(`${API_BASE}${profilePath}`);
      expect(res.status()).toBe(404);
      expect(await res.text()).not.toMatch(/public_package|published_package|preview_digest/);
    }
    expect((await request.get(`${API_BASE}${disclosurePath}`)).status()).toBe(401);
    const outsiderHeaders = { Authorization: `Bearer ${outsider.token}` };
    expect((await request.get(`${API_BASE}${targetPath}`, { headers: outsiderHeaders })).status()).toBe(403);
    expect((await request.get(`${API_BASE}${bPath}`, { headers: outsiderHeaders })).status()).toBe(404);
    expect((await request.get(`${API_BASE}${disclosurePath}`, { headers: outsiderHeaders })).status()).toBe(403);
  };
  await assertNoPublication();

  const writes: { method: string; path: string; body: unknown }[] = [], previews: string[] = [], errors: string[] = [];
  const unexpectedWrites: string[] = [];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (url.origin !== api.origin && url.origin !== web.origin) return route.abort();
    if (method === "GET" || method === "OPTIONS") {
      if (url.origin === api.origin && method === "GET" && url.pathname.endsWith("/package-disclosure")) previews.push(url.pathname);
      return route.continue();
    }
    if (url.origin === api.origin && ((url.pathname === tariffPath && method === "PATCH") || (url.pathname === disclosurePath && method === "PUT"))) {
      writes.push({ method, path: url.pathname, body: req.postDataJSON() });
      return route.continue();
    }
    if (url.origin === api.origin && url.pathname === "/analytics/events") return route.abort();
    unexpectedWrites.push(`${method} ${url.pathname}`);
    return route.abort();
  });
  page.on("pageerror", error => errors.push(error.message));
  const match = (response: Response, method: string, target: string) =>
    new URL(response.url()).origin === api.origin && new URL(response.url()).pathname === target && response.request().method() === method;
  await page.setViewportSize({ width: 390, height: 844 });
  await injectSession(page, owner.token, org.id);
  await page.goto("/cabinet/performer/services");
  const widget = page.locator("section.dashboard-widget", { has: page.getByRole("heading", { name: "Витрина и райдер" }) });
  const select = widget.getByTestId("performer-artist-selector").locator("select");
  const summary = widget.getByTestId("performer-portfolio-summary");
  const draft = widget.getByTestId(`performer-tariff-package-${tb}`);
  const consent = widget.getByTestId(`performer-tariff-disclosure-${tb}`);
  await expect(select.locator("option")).toHaveText(targets.map(t => t.label));
  expect(await select.locator("option").evaluateAll(options => options.map(o => (o as HTMLOptionElement).value))).toEqual(targets.map(t => t.resource_id));
  await expect(select).toHaveValue(a.id);
  await expect(summary).toContainText(a.name);
  await select.selectOption(b.id);
  await expect(select).toHaveValue(b.id);
  await expect(summary).toContainText(b.name);
  await expect(widget.getByTestId(`performer-tariff-package-${ta}`)).toHaveCount(0);
  await expect(widget.getByTestId(`performer-tariff-disclosure-${ta}`)).toHaveCount(0);
  await expect(widget.getByTestId("performer-public-link")).toHaveCount(0);
  await expect(widget.getByTestId("performer-share-link")).toHaveCount(0);
  await expect(widget.getByText("Публичная карточка пока недоступна заказчикам.", { exact: true })).toBeVisible();
  expect(writes).toEqual([]); expect(previews).toEqual([]);

  await draft.locator("summary").click();
  await draft.getByRole("button", { name: "Изменить параметры пакета" }).click();
  await expect(draft.getByLabel("Количество сетов")).toHaveValue("7");
  await draft.getByLabel("Количество сетов").fill("8");
  const patch = page.waitForResponse(r => match(r, "PATCH", tariffPath));
  await draft.getByRole("button", { name: "Сохранить параметры" }).click();
  expect((await patch).status()).toBe(200);
  await expect(draft.getByRole("button", { name: "Изменить параметры пакета" })).toBeEnabled();
  const afterPackage = await readPrivate(bPath);
  const packageValue = { version: 1, artist: { sets: 8 } };
  expect(afterPackage.tariffs).toEqual([{ id: tb, title: "Синтетический тариф B", honorarium_rub: 40000, public_package: packageValue }]);
  expect(previews).toEqual([]);
  const initial = await readPreview(disclosurePath);
  expect(initial).toMatchObject({ enabled: false, preview: { id: tb, public_package: packageValue } });
  await consent.locator("summary").click();
  await expect(consent.getByRole("heading", { name: "Синтетический тариф B" })).toBeVisible();
  const checkbox = consent.getByRole("checkbox");
  const enable = consent.getByRole("button", { name: "Подтвердить согласие на будущий показ" });
  await expect(checkbox).not.toBeChecked(); await expect(enable).toBeDisabled();
  await checkbox.check();
  const saved = page.waitForResponse(r => match(r, "PUT", disclosurePath));
  await enable.click();
  expect(await (await saved).json()).toEqual({ enabled: true });
  await expect(consent.getByText("Согласие на будущий показ сохранено.", { exact: true })).toBeVisible();
  const enabled = await readPreview(disclosurePath);
  expect(enabled.enabled).toBe(true);
  expect(enabled.preview_digest).toBe(initial.preview_digest);
  expect(enabled.revision).not.toBe(initial.revision);
  await assertNoPublication();
  await consent.getByRole("button", { name: "Отозвать согласие", exact: true }).click();
  const revoked = page.waitForResponse(r => match(r, "PUT", disclosurePath));
  await consent.getByRole("button", { name: "Подтвердить отзыв согласия" }).click();
  expect(await (await revoked).json()).toEqual({ enabled: false });
  await expect(checkbox).not.toBeChecked(); await expect(enable).toBeDisabled();
  expect((await readPreview(disclosurePath)).enabled).toBe(false);
  expect(writes).toEqual([
    { method: "PATCH", path: tariffPath, body: { public_package: packageValue } },
    { method: "PUT", path: disclosurePath, body: { enabled: true, expected_preview_digest: initial.preview_digest, expected_revision: initial.revision } },
    { method: "PUT", path: disclosurePath, body: { enabled: false } },
  ]);
  expect(previews).toEqual([disclosurePath, disclosurePath, disclosurePath]);
  await page.reload();
  await expect(select).toHaveValue(b.id);
  await expect(summary).toContainText(b.name);
  await expect(widget.getByTestId(`performer-tariff-package-${ta}`)).toHaveCount(0);
  await expect(draft).toHaveCount(1);
  expect((await getTargets()).items).toEqual(targets);
  expect(await readPrivate(aPath)).toEqual(originalA);
  expect(await readPreview(aDisclosurePath)).toEqual(originalAPreview);
  expect(await readPrivate(bPath)).toEqual(afterPackage);
  expect(originalA.publication_reason_codes).toContain("calendar_entries");
  expect(afterPackage.publication_reason_codes).not.toContain("calendar_entries");
  await page.screenshot({ path: info.outputPath("real-multi-artist-selected-b.png") });

  // Services can remember B, but home readiness is explicitly the canonical
  // first target A. Compare the displayed value to the actual scoped API receipt.
  const readinessPath = `/organizations/${org.id}/supply-completeness`;
  const readiness = await successful(await request.get(`${API_BASE}${readinessPath}`, { headers }), "read canonical artist readiness");
  expect(readiness).toMatchObject({ applicable: true, resource_type: "artist", resource_id: a.id, publication_enabled: false, eligible: false });
  expect(readiness.items).toContainEqual(expect.objectContaining({ id: "calendar_entries", done: false }));
  expect(readiness.reason_codes).toContain("calendar_entries");
  expect(readiness.score).toBeGreaterThanOrEqual(0);
  expect(readiness.score).toBeLessThan(100);
  await page.goto("/cabinet/performer");
  const homeSummary = page.getByRole("region", { name: "Сводка кабинета" });
  const profileMetric = homeSummary.locator(".cabinet-metric").filter({ has: page.getByText("Профиль", { exact: true }) });
  await expect(profileMetric.locator(".cabinet-metric-value")).toHaveText(`${readiness.score}%`);
  await expect(profileMetric.locator(".cabinet-metric-hint")).toContainText(a.name);
  await expect(profileMetric.locator(".cabinet-metric-hint")).not.toContainText(b.name);
  await expect(page.getByText(`Профиль в сводке: ${a.name}`, { exact: true })).toBeVisible();
  await expect(page.getByTestId("performer-draft-banner")).toContainText(a.name);
  await expect(page.getByRole("link", { name: "Смотреть профиль", exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Настроить профиль", exact: true })).toHaveAttribute("href", "/cabinet/performer/services");
  await expect(page.getByRole("progressbar", { name: "Полнота профиля" })).toHaveAttribute("value", String(readiness.score));
  await page.screenshot({ path: info.outputPath("real-multi-artist-home-readiness-a.png") });
  await page.goto("/cabinet/performer/services");
  await expect(select).toHaveValue(b.id);
  await expect(summary).toContainText(b.name);
  await expect(draft).toHaveCount(1);
  expect(previews).toEqual([disclosurePath, disclosurePath, disclosurePath]);
  console.log(JSON.stringify({ readinessScore: readiness.score, homeProfile: "canonical A", servicesProfile: "saved B" }));
  await assertNoPublication();
  expect(unexpectedWrites).toEqual([]); expect(errors).toEqual([]); expect(writes).toHaveLength(3);
  console.log(JSON.stringify({ targets: targets.length, packageWrites: 1, consentWrites: 2, previewReads: previews.length, unexpectedWrites, errors }));
});
