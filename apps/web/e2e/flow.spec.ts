import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, injectSession, seedRequestAwaitingOffer } from "./helpers";

test("главная: бренд и поиск", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle(/Букер/);
  await expect(page.getByRole("heading", { name: "BUKER", level: 1, exact: true })).toBeVisible();
  await page.getByRole("navigation", { name: "Основная навигация" })
    .getByRole("link", { name: "Артисты", exact: true }).click();
  await expect(page).toHaveURL(/\/search\?kind=artist$/);
  await expect(page.getByRole("heading", { name: /Найдите тех/ })).toBeVisible();
});

test("юридический пакет опубликован как черновик", async ({ page }) => {
  await page.goto("/legal/offer");
  await expect(
    page.getByRole("heading", { name: "Публичная оферта цифровых услуг Букер" }),
  ).toBeVisible();
  await expect(page.getByText("не является исполнителем выступления", { exact: false })).toBeVisible();
  await expect(page.getByText(/Не оферта.*письменно не утвердят документ/)).toBeVisible();
  await expect(page.getByText(/согласование активной версии обеими сторонами/)).toBeVisible();
  await expect(page.getByText(/Подтверждение одной стороны сделку не закрывает/)).toBeVisible();
});

test("заявка → оффер: API seed, artist cabinet, Deal Room", async ({ page, request }) => {
  test.skip(!(await apiHealth(request)), `API недоступен (${API_BASE})`);

  const ctx = await seedRequestAwaitingOffer(request);
  await injectSession(page, ctx.ownerToken, ctx.artistOrgId);

  await page.goto("/cabinet");
  await expect(page.getByRole("heading", { name: "Новые заявки" })).toBeVisible();
  await expect(page.getByText(ctx.eventTitle)).toBeVisible();
  await page.getByRole("article").filter({ hasText: ctx.eventTitle })
    .getByRole("link", { name: "Ответить на заявку" }).click();
  await page.getByRole("list", { name: "Выбор заявки" })
    .getByRole("button", { name: new RegExp(ctx.eventTitle) }).click();
  const detail = page.getByTestId("performer-requests-inbox");
  await expect(detail.getByRole("heading", { name: ctx.eventTitle })).toBeVisible();
  await detail.getByRole("button", { name: "Создать предложение" }).click();

  await expect(page).toHaveURL(/\/deals\//, { timeout: 15_000 });
  await expect(page.getByRole("tab", { name: "Чат" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Условия" })).toBeVisible();
});

test("студия события и каталог доступны", async ({ page }) => {
  await page.goto("/events/new");
  await expect(page.getByRole("navigation", { name: "Части события" })).toBeVisible();
  await page.goto("/search");
  await expect(page.getByRole("heading", {
    level: 1,
    name: /Найдите тех,\s*кто нужен именно вам/,
  })).toBeVisible();
  await expect(page.getByRole("form", { name: "Быстрый поиск" })).toBeVisible();
});
