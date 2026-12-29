import { expect, test } from "@playwright/test";

test.describe("Public search", () => {
  test("home → event guest count → venue selection", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("navigation", { name: "Основная навигация" })
      .getByRole("link", { name: "Создать событие" }).click();
    const parts = page.getByRole("navigation", { name: "Части события" });
    await parts.getByRole("button", { name: "Гости", exact: true }).click();
    await page.getByRole("spinbutton", { name: /Своё число/ }).fill("80");
    await page.getByRole("button", { name: "Выбрать", exact: true }).click();
    await expect(page.getByRole("listbox", { name: "Формат" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Гости: 80 · гостей — изменить", exact: true })
      .filter({ hasText: /\b80\b/ })).toBeVisible();
    await parts.getByRole("button", { name: "Площадка", exact: true }).click();
    const venue = page.getByRole("option", { name: /Клуб Сигнал/ });
    await venue.click();
    await expect(page.getByRole("dialog", { name: "Клуб Сигнал" })).toBeVisible();
  });

  test("catalog filters preserve artist format and budget", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/search?city=Москва&kind=artist");
    const format = page.getByRole("textbox", { name: "Формат (исполнитель)" });
    const budget = page.getByRole("spinbutton", { name: "Бюджет до, ₽" });
    await expect(page.locator('input[name="travel"]')).toHaveCount(3);
    await format.fill("club");
    await budget.fill("90000");
    await page.getByRole("button", { name: "Показать варианты" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("format") === "club"
      && url.searchParams.get("budget_max") === "90000" && url.searchParams.get("kind") === "artist");
    await expect(format).toHaveValue("club");
    await expect(budget).toHaveValue("90000");
  });

  test("services keep event date and apply only supported filters", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const date = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    await page.goto(`/search?kind=service&city=Москва&category=dj&date=${date}&format=club&travel=true&guests=80&exclude=old`);
    await expect(page.locator("form :is([name=format],[name=travel],[name=guests],[name=exclude],[name=seating],[name=district],[name=metro])")).toHaveCount(0);
    await expect(page.locator(".catalog-query-summary")).not.toContainText(/club|гостей|отменённых/);
    await expect(page.getByLabel("Дата события", { exact: true })).toHaveValue(date);
    const budget = page.getByRole("spinbutton", { name: "Бюджет до, ₽" });
    const apply = page.getByRole("button", { name: "Показать варианты" });
    const nova = page.getByTestId("public-services-grid").getByRole("link", { name: "Открыть профиль: DJ Nova" });
    await budget.fill("90000");
    await apply.click();
    await expect(page).toHaveURL(url => url.searchParams.get("budget_max") === "90000");
    await expect(nova).toBeVisible();
    const profile = new URL((await nova.getAttribute("href"))!, page.url());
    expect(profile.pathname).toMatch(/^\/artists\//);
    expect(profile.searchParams.get("date")).toBe(date);
    expect(profile.searchParams.get("city")).toBe("Москва");
    expect(profile.searchParams.get("category")).toBe("dj");
    await budget.fill("75000");
    await apply.click();
    await expect(page).toHaveURL(url => url.searchParams.get("budget_max") === "75000");
    await expect(page.locator(".catalog-count")).toContainText("0 вариантов");
    await expect(nova).toHaveCount(0);
    await page.getByRole("link", { name: "Сбросить фильтры" }).click();
    await expect(page).toHaveURL(url => url.searchParams.get("date") === date
      && !url.searchParams.has("category") && !url.searchParams.has("budget_max"));
    await expect(budget).toHaveValue("");
    await expect(nova).toBeVisible();
    const resetProfile = new URL((await nova.getAttribute("href"))!, page.url());
    expect(resetProfile.searchParams.get("date")).toBe(date);

    for (const query of ["city=Москва&category=host", "city=Казань&category=dj"]) {
      await page.goto(`/search?kind=service&${query}`);
      await expect(page.locator(".catalog-count")).toContainText("0 вариантов");
      await expect(nova).toHaveCount(0);
    }
  });

  test("service reset from a deep link is a document navigation with event context", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const date = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    await page.goto(`/search?kind=service&city=Москва&category=dj&date=${date}&budget_max=75000&event=synthetic-event&requirement=synthetic-requirement`);
    await expect(page.locator(".catalog-count")).toContainText("0 вариантов");
    const toggle = page.locator(".catalog-filters .filter-toggle");
    // Confirm the client is hydrated, so an unhydrated Link cannot accidentally
    // satisfy the native navigation guarantee.
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const reset = page.getByRole("link", { name: "Сбросить фильтры" });
    const target = (url: URL) => url.pathname === "/search"
      && url.searchParams.get("kind") === "service"
      && url.searchParams.get("city") === "Москва"
      && url.searchParams.get("date") === date
      && url.searchParams.get("event") === "synthetic-event"
      && url.searchParams.get("requirement") === "synthetic-requirement"
      && !url.searchParams.has("category") && !url.searchParams.has("budget_max");
    expect(target(new URL((await reset.getAttribute("href"))!, page.url()))).toBe(true);
    await reset.focus();
    await Promise.all([
      page.waitForRequest(request => request.isNavigationRequest() && target(new URL(request.url())), { timeout: 5000 }),
      reset.press("Enter"),
    ]);
    await expect(page).toHaveURL(target);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("spinbutton", { name: "Бюджет до, ₽" })).toHaveValue("");
    await expect(page.getByRole("radio", { name: "Все категории" })).toBeChecked();
    await expect(page.getByTestId("public-services-grid").getByRole("link", { name: "Открыть профиль: DJ Nova" })).toBeVisible();
  });

  test("E03: synthetic venue slots never claim confirmed availability", async ({ page }) => {
    await page.goto("/search?city=Москва&kind=venue");
    await expect(page.getByRole("heading", { name: "Площадки подключаются" })).toBeVisible();

    // Exercise the public profile with a synthetic open slot even while venue search is closed.
    const id = "e03-synthetic";
    const name = "Тестовый зал E03";
    const hall = "Зал с ориентировочным календарём";
    const starts = Date.now() + 7 * 86400_000;
    let availabilityMode = "synthetic";
    await page.route(`**/venues/${id}`, async route => {
      if (route.request().isNavigationRequest()) return route.continue();
      await route.fulfill({ json: {
        id, name, city: "Москва", verified: true, availability_mode: availabilityMode,
        halls: [{ id: "e03-hall", name: hall, capacity: 100 }], facts: { reviews: 0 }, tariffs: [],
        slots: [{ id: "e03-slot", hall, hall_id: "e03-hall", status: "open", starts_at: new Date(starts).toISOString(),
          ends_at: new Date(starts + 3600_000).toISOString() }],
      } });
    });
    await page.goto(`/venues/${id}`);
    await expect(page.getByRole("heading", { level: 1, name: new RegExp(name) })).toBeVisible();
    const calendar = page.getByRole("region", { name: "Ближайшие даты" });
    await expect(calendar.getByText(/Календарь ориентировочный/)).toBeVisible();
    const slot = calendar.getByRole("listitem").filter({ hasText: hall });
    await expect(slot).toBeVisible();
    await expect(slot.getByText("уточнить доступность", { exact: true })).toBeVisible();
    await expect(slot.getByText(/^(свободен|есть свободные даты)$/i)).toHaveCount(0);

    availabilityMode = "owner";
    await page.reload();
    await expect(slot.getByText("свободен", { exact: true })).toBeVisible();
    await expect(calendar.getByText(/Календарь ориентировочный/)).toHaveCount(0);
  });
});
