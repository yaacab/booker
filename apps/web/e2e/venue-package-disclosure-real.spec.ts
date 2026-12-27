import { expect, test, type APIResponse } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

type Package = {
  version: 1; tariff_unit: "event";
  venue: { hall_id: string; guest_limit: number };
  items: { category: "sound"; label: string; fulfilment: "included" }[];
};
type Preview = {
  enabled: boolean; revision: string | null; preview_digest: string;
  preview: { id: string; title: string; honorarium_rub: number; public_package: Package };
};

async function successful(response: APIResponse, label: string) {
  expect(response.ok(), `${label}: HTTP ${response.status()}`).toBe(true);
  return response.json();
}

test("real private venue consent uses exact hall and preview revision, recovers read-only, and never publishes a package", async ({ page, request, baseURL }, info) => {
  test.setTimeout(90_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  const isolated = (url: URL, ordinaryPort: string) => url.protocol === "http:" && url.hostname === "127.0.0.1" && !!url.port && url.port !== ordinaryPort;
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      !process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/") ||
      !process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/") ||
      process.env.BOOKER_PAYMENT_PROVIDER !== "stub" || process.env.BOOKER_EMAIL_PROVIDER !== "disabled" ||
      (process.env.BOOKER_SMS_PROVIDER || "disabled") !== "disabled" || (process.env.BOOKER_PUSH_PROVIDER || "disabled") !== "disabled" ||
      !isolated(api, "8000") || !isolated(web, "3000") || api.origin === web.origin ||
      process.env.BOOKER_CORS_ORIGINS !== web.origin) throw new Error("Venue consent fixture requires isolated loopback test SQLite and disabled delivery");

  const owner = await login(request, DEMO_ACCOUNTS.venue);
  const admin = await login(request, DEMO_ACCOUNTS.admin);
  // A fresh workspace prevents selecting an existing demo venue via calendar-targets.
  const org = await successful(await request.post(`${API_BASE}/orgs`, {
    headers: { Authorization: `Bearer ${owner.token}` },
    data: { name: "Synthetic consent venue workspace", kind: "venue", city: "Москва", confirm_another_workspace: true },
  }), "create isolated synthetic workspace");
  const membership = (await fetchMe(request, owner.token)).organizations.find(item => item.id === org.id);
  expect(membership?.kind).toBe("venue");
  expect(membership?.role).toBe("owner");
  const headers = { Authorization: `Bearer ${owner.token}`, "X-Booker-Org": org.id };
  const venue = await successful(await request.post(`${API_BASE}/venues`, {
    headers, data: { organization_id: org.id, name: "Synthetic private venue", city: "Москва", capacity: 80 },
  }), "create synthetic venue");
  const path = `/venues/${venue.id}`;
  const second = await successful(await request.post(`${API_BASE}${path}/halls`, {
    headers, data: { name: "Синтетический второй зал", capacity: 120 },
  }), "create exact second hall");
  expect(second.id).not.toBe(venue.hall_id);
  const packageValue: Package = { version: 1, tariff_unit: "event", venue: { hall_id: second.id, guest_limit: 100 },
    items: [{ category: "sound", label: "Синтетический состав пакета", fulfilment: "included" }] };
  const title = "Синтетический тариф согласия", price = 80000, updatedPrice = 81000;
  const tariff = await successful(await request.post(`${API_BASE}${path}/tariffs`, {
    headers, data: { title, honorarium_rub: price, public_package: packageValue },
  }), "save explicit private B3 package");
  const sibling = await successful(await request.post(`${API_BASE}${path}/tariffs`, {
    headers, data: { title: "Синтетический соседний тариф", honorarium_rub: 95000 },
  }), "create sibling tariff");
  const tariffPath = `${path}/tariffs/${tariff.id}`, disclosurePath = `${tariffPath}/package-disclosure`;
  const slotStart = new Date(Date.now() + 45 * 86_400_000);
  for (const hallId of [venue.hall_id, second.id]) {
    await successful(await request.post(`${API_BASE}/slots`, { headers, data: {
      resource_type: "hall", resource_id: hallId, starts_at: slotStart.toISOString(),
      ends_at: new Date(slotStart.getTime() + 4 * 3_600_000).toISOString(),
    }}), "create positive synthetic hall slot");
  }
  await successful(await request.post(`${API_BASE}/admin/verifications`, {
    headers: { Authorization: `Bearer ${admin.token}` },
    data: { target_type: "venue", target_id: venue.id, approve: true, notes: "Synthetic consent integration fixture" },
  }), "approve fixture venue");
  await successful(await request.put(`${API_BASE}${path}/photos`, { headers, data: {
    photo_url: "/design/puzzle-venue.png", photo_source_url: "/design/puzzle-venue.png", photo_rights_status: "owned",
    rights_attested: true, sort_order: 0,
  }}), "record synthetic fixture photo");
  await successful(await request.put(`${API_BASE}${path}/publication-evidence`, { headers, data: {
    calendar_confirmed_through: new Date(Date.now() + 90 * 86_400_000).toISOString(),
  }}), "record fixture calendar horizon");
  await successful(await request.put(`${API_BASE}${path}/publication`, { headers, data: { enabled: true, state_version: 0 } }), "publish synthetic profile only");

  const privateTariff = async () => {
    const response = await request.get(`${API_BASE}${path}`, { headers });
    expect(response.headers()["cache-control"]).toContain("no-store");
    const data = await successful(response, "private venue profile");
    expect(data.tariffs.find((t: { id:string }) => t.id === sibling.id)).toEqual({
      id: sibling.id, title: "Синтетический соседний тариф", honorarium_rub: 95000, public_package: null,
    });
    return data.tariffs.find((t: { id:string }) => t.id === tariff.id);
  };
  const publicTariff = async (amount: number) => {
    const data = await successful(await request.get(`${API_BASE}${path}`), "actual guest venue profile");
    expect(data.tariffs.find((t: { id:string }) => t.id === tariff.id)).toEqual({ id: tariff.id, title, honorarium_rub: amount });
    expect(JSON.stringify(data.tariffs)).not.toMatch(/public_package|published_package|preview_digest|package_disclosure/);
  };
  const readConsent = async () => {
    const response = await request.get(`${API_BASE}${disclosurePath}`, { headers });
    expect(response.headers()["cache-control"]).toContain("no-store");
    return await successful(response, "actual private consent preview") as Preview;
  };
  expect((await privateTariff()).public_package).toEqual(packageValue);
  await publicTariff(price);
  expect((await request.get(`${API_BASE}${disclosurePath}`)).status()).toBe(401);
  const initial = await readConsent();
  expect(initial).toEqual({ enabled: false, revision: null, preview_digest: expect.stringMatching(/^[a-f0-9]{64}$/),
    preview: { id: tariff.id, title, honorarium_rub: price, public_package: packageValue } });

  let failNextAcknowledgedRead = false, injectAfterEnable = false;
  const gets: string[] = [];
  const writes: { method:string; path:string; body:unknown; status:number }[] = [];
  const unexpectedWrites: string[] = [];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
    const req = route.request(), url = new URL(req.url()), method = req.method();
    if (url.origin !== api.origin && url.origin !== web.origin) return route.abort();
    if (url.origin !== api.origin) return route.continue();
    if (method === "GET" && url.pathname.endsWith("/package-disclosure")) {
      gets.push(url.pathname);
      if (url.pathname === disclosurePath && failNextAcknowledgedRead) {
        failNextAcknowledgedRead = false;
        return route.fulfill({ status: 503, json: { detail: "Synthetic acknowledged read failure" },
          headers: { "Access-Control-Allow-Origin": web.origin } });
      }
    }
    if (method === "OPTIONS" || method === "GET") return route.continue();
    if ((method === "PUT" && url.pathname === disclosurePath) || (method === "PATCH" && url.pathname === tariffPath)) {
      // Real API handles every mutation. Only its subsequent read may be fault-injected.
      const body = req.postDataJSON();
      const response = await route.fetch();
      writes.push({ method, path: url.pathname, body, status: response.status() });
      if (injectAfterEnable && method === "PUT" && body.enabled === true && response.ok()) {
        injectAfterEnable = false;
        failNextAcknowledgedRead = true;
      }
      return route.fulfill({ response });
    }
    // Client telemetry is irrelevant; no other API write may reach the fixture.
    if (url.pathname !== "/analytics/events") unexpectedWrites.push(`${method} ${url.pathname}`);
    return route.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await injectSession(page, owner.token, org.id);
  await page.goto("/cabinet/venue/halls");
  const row = page.locator(".venue-tariffs > ul > li").filter({ hasText: title });
  await expect(row).toBeVisible({ timeout: 15000 });
  expect(gets).toEqual([]);
  await row.locator("summary").filter({ hasText: "Согласие на показ пакета" }).click();
  const panel = row.getByRole("region", { name: "Согласие на показ пакета", exact: true });
  const preview = panel.getByRole("region", { name: "Точный частный предпросмотр пакета" });
  const checkbox = panel.getByRole("checkbox");
  const enable = panel.getByRole("button", { name: "Подтвердить согласие на будущий показ" });
  const retry = panel.getByRole("button", { name: "Повторить загрузку предпросмотра" });
  await expect(preview.getByText("Синтетический второй зал", { exact: true })).toBeVisible();
  await expect(preview.getByText("Синтетический состав пакета", { exact: true })).toBeVisible();
  await expect(preview.getByText("80 000 ₽", { exact: true })).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  await expect(enable).toBeDisabled();
  expect(gets).toEqual([disclosurePath]);
  expect(writes).toEqual([]);
  await checkbox.check();

  // Same workspace, separate API client changes only the price while this tab has
  // a checked old review. The real compare-and-swap must reject that review.
  await successful(await request.patch(`${API_BASE}${tariffPath}`, { headers, data: { honorarium_rub: updatedPrice } }), "concurrent legacy price edit");
  expect((await privateTariff()).public_package).toEqual(packageValue);
  const changed = await readConsent();
  expect(changed.enabled).toBe(false);
  expect(changed.revision).not.toBe(initial.revision);
  expect(changed.preview_digest).not.toBe(initial.preview_digest);
  expect(changed.preview.honorarium_rub).toBe(updatedPrice);
  await enable.click();
  await expect(panel.getByText(/Предпросмотр изменился или недоступен/)).toBeVisible();
  expect(writes).toEqual([{ method: "PUT", path: disclosurePath, status: 409,
    body: { enabled: true, expected_preview_digest: initial.preview_digest, expected_revision: initial.revision } }]);
  await retry.click();
  await expect(preview.getByText("81 000 ₽", { exact: true })).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  await expect(enable).toBeDisabled();
  await checkbox.check();
  injectAfterEnable = true;
  await enable.click();
  await expect(panel.getByText(/Согласие сохранено, но актуальные сведения ещё не обновились/)).toBeVisible();
  expect(writes[1]).toEqual({ method: "PUT", path: disclosurePath, status: 200,
    body: { enabled: true, expected_preview_digest: changed.preview_digest, expected_revision: changed.revision } });
  expect(writes).toHaveLength(2);
  const acknowledged = await readConsent();
  expect(acknowledged.enabled).toBe(true);
  expect(acknowledged.revision).not.toBe(changed.revision);
  await publicTariff(updatedPrice);
  await panel.screenshot({ path: info.outputPath("acknowledged-read-failure.png") });
  const readsBefore = gets.length;
  await retry.click();
  await expect(panel.getByText("Согласие на будущий показ сохранено.", { exact: true })).toBeVisible();
  expect(gets).toHaveLength(readsBefore + 1);
  expect(writes).toHaveLength(2);
  await panel.getByRole("button", { name: "Отозвать согласие", exact: true }).click();
  expect(writes).toHaveLength(2);
  await panel.getByRole("button", { name: "Подтвердить отзыв согласия" }).click();
  await expect(panel.getByText("Согласие на будущий показ не дано.", { exact: true })).toBeVisible();
  await expect(enable).toBeDisabled();
  expect(writes[2]).toEqual({ method: "PUT", path: disclosurePath, status: 200, body: { enabled: false } });
  const revoked = await readConsent();
  expect(revoked.enabled).toBe(false);
  expect(revoked.revision).not.toBe(acknowledged.revision);
  expect(revoked.preview_digest).toBe(acknowledged.preview_digest);
  expect((await privateTariff()).public_package).toEqual(packageValue);
  await publicTariff(updatedPrice);

  // A further package-only edit must preserve legacy price and invalidate the
  // loaded review (no eager refetch or accidental consent replay).
  const countBeforeEdit = gets.length;
  await row.locator("summary").filter({ hasText: "Черновик пакета тарифа" }).click();
  const draft = row.getByRole("region", { name: "Черновик пакета", exact: true });
  await draft.getByRole("button", { name: "Изменить параметры пакета" }).click();
  await expect(draft.getByRole("combobox", { name: "Зал", exact: true })).toHaveValue(second.id);
  await draft.getByLabel("Ограничение гостей").fill("110");
  await draft.getByRole("button", { name: "Сохранить параметры" }).click();
  await expect(draft.getByRole("button", { name: "Изменить параметры пакета" })).toBeVisible();
  await expect(checkbox).toHaveCount(0);
  expect(gets).toHaveLength(countBeforeEdit);
  expect(writes[3]).toEqual({ method: "PATCH", path: tariffPath, status: 200,
    body: { public_package: { ...packageValue, venue: { hall_id: second.id, guest_limit: 110 } } } });
  expect(writes).toHaveLength(4);
  const edited = await privateTariff();
  expect(edited.honorarium_rub).toBe(updatedPrice);
  expect(edited.public_package.venue).toEqual({ hall_id: second.id, guest_limit: 110 });
  const editedConsent = await readConsent();
  expect(editedConsent.enabled).toBe(false);
  expect(editedConsent.revision).not.toBe(revoked.revision);
  await retry.click();
  await expect(preview.getByText("110", { exact: true })).toBeVisible();
  await expect(checkbox).not.toBeChecked();
  expect(gets.every(item => item === disclosurePath)).toBe(true);
  expect(writes).toHaveLength(4);
  expect(unexpectedWrites).toEqual([]);
  await publicTariff(updatedPrice);
  await panel.screenshot({ path: info.outputPath("fresh-unchecked-private-review.png") });
});
