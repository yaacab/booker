import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("missing public profiles keep their generic title and noindex", async ({ page, request, baseURL }) => {
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  for (const [kind, title, message] of [
    ["artists", "Артист · Букер", "Не найден"],
    ["venues", "Площадка · Букер", "Не найдена"],
  ]) {
    const path = `/${kind}/00000000-0000-4000-8000-000000000000`;
    expect((await request.get(API_BASE + path)).status()).toBe(404);
    await page.goto(path);
    await expect(page.getByRole("alert").filter({ hasText: message })).toBeVisible();
    await expect(page).toHaveTitle(title);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Повторить загрузку профиля" })).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});
