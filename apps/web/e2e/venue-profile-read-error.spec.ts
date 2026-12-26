import { expect, test, type Page } from "@playwright/test";
import { API_BASE } from "./helpers";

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
