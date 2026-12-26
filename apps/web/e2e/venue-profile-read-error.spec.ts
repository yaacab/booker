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
