import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, apiHealth, fetchMe, injectSession, login } from "./helpers";

test("saved searches distinguish failed reads from genuine empty and retry without resubmitting", async ({ page, request }) => {
  test.setTimeout(60_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const session = await login(request, DEMO_ACCOUNTS.customer);
  const me = await fetchMe(request, session.token);
  const org = me.organizations.find((o) => o.kind === "customer");
  expect(org?.id).toBeTruthy();
  await injectSession(page, session.token, org!.id);
  const headers = { Authorization: `Bearer ${session.token}`, "X-Booker-Org": org!.id };
  const existing = await request.get(`${API_BASE}/saved-searches`, { headers });
  expect(existing.ok()).toBeTruthy();
  expect(await existing.json()).toMatchObject({ items: [] });

  let failRead = true;
  let posts = 0;
  await page.route(`${API_BASE}/saved-searches`, async (route) => {
    if (route.request().method() === "GET" && failRead) {
      await route.fulfill({ status: 503, json: { detail: "Synthetic read failure" } });
    } else {
      if (route.request().method() === "POST") posts += 1;
      await route.continue();
    }
  });

  await page.goto("/cabinet/customer/saved-searches");
  const main = page.locator("main.saved-searches-reference");
  const empty = main.getByRole("heading", { name: "Пока нет сохранённых поисков" });
  const retry = main.getByRole("button", { name: "Повторить загрузку" });
  await expect(main.getByRole("alert")).toContainText("Сервис временно недоступен");
  await expect(empty).toBeHidden();
  await expect(retry).toBeVisible();

  await main.getByRole("button", { name: "Новый поиск" }).click();
  const name = main.getByLabel("Название", { exact: true });
  const save = main.getByRole("button", { name: "Сохранить поиск" });
  const title = `E2E поиск ${Date.now()}`;
  await name.fill(title);
  await expect(save).toBeDisabled();
  failRead = false;
  await retry.click();
  await expect(empty).toBeVisible();
  await expect(name).toHaveValue(title);
  await expect(save).toBeEnabled();

  failRead = true;
  await save.click();
  await expect(main.getByRole("alert")).toContainText("Сервис временно недоступен");
  await expect(retry).toBeVisible();
  await expect(empty).toBeHidden();
  await expect(save).toBeDisabled();
  const saved = await request.get(`${API_BASE}/saved-searches`, { headers });
  expect(saved.ok()).toBeTruthy();
  const rows = (await saved.json()).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ name: title, notify_consent: false });

  failRead = false;
  await retry.click();
  await expect(main.getByRole("link", { name: `Открыть в каталоге: ${title}` })).toBeVisible();
  await expect(retry).toBeHidden();
  await expect(main.getByRole("switch", { name: `Уведомления для поиска «${title}»` })).toHaveAttribute("aria-checked", "false");
  expect(posts).toBe(1);

  const removed = await request.delete(`${API_BASE}/saved-searches/${rows[0].id}`, { headers });
  expect(removed.ok()).toBeTruthy();
});
