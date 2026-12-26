import { expect, test, type Page, type APIRequestContext } from "@playwright/test";
import { API_BASE, getJson, injectSession, postJson, register } from "./helpers";

const DRAFT_KEY = "booker.eventStudioMapDraft";
const SUBMIT_KEY = "booker.eventStudioSubmitKey";
const unconfirmed = "Событие создано. Не удалось подтвердить отправку всех запросов.";

type Created = {
  id: string;
  replayed: boolean;
  requirements: { id: string; category_code: string; qty: number }[];
};

async function checkLostAcknowledgement({ page, request }: { page: Page; request: APIRequestContext }) {
  // This proof is deliberately restricted to an isolated synthetic API.
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  const health = await request.get(`${API_BASE}/health`);
  expect(health.ok()).toBeTruthy();
  expect(await health.json()).toMatchObject({ event_create_idempotency_v1: true });

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const customer = await register(request, `event-create-recovery-${suffix}@booker.test`, "Recovery test customer");
  const org = await postJson<{ id: string }>(request, "/orgs", customer.token, {
    name: `Recovery test ${suffix}`, kind: "customer",
  });
  const catalog = await getJson<{ items: { id: string; name: string; category: string }[] }>(
    request, "/catalog/search?city=Москва", customer.token, org.id,
  );
  const artist = catalog.items.find(item => item.name === "DJ Nova");
  expect(artist).toBeDefined();
  const draft = {
    title: `E2E lost acknowledgement ${suffix}`, kind: "Свадьба", city: "Москва",
    date: "", startsAt: "17:00", endsAt: "23:00", guests: 80,
    talentIds: [artist!.id], requirements: ["Звук и свет"], version: 9,
  };
  const readEvents = () => getJson<{ items: { id: string; title: string; status: string }[] }>(
    request, `/events?organization_id=${org.id}`, customer.token, org.id,
  );
  expect((await readEvents()).items).toEqual([]);

  await page.route("https://**", route => route.abort());
  await injectSession(page, customer.token, org.id);
  await page.evaluate(({ key, draft }) => {
    localStorage.setItem(key, JSON.stringify({ draft, savedAt: new Date().toISOString() }));
  }, { key: DRAFT_KEY, draft });

  const creates: { key: string | undefined; body: string | null; status: number; result: Created }[] = [];
  let requestPosts = 0;
  await page.route(url => url.origin === new URL(API_BASE).origin && /^\/events\/[^/]+\/requests$/.test(url.pathname), async route => {
    if (route.request().method() === "POST") requestPosts++;
    await route.fallback();
  });
  await page.route(url => url.origin === new URL(API_BASE).origin && url.pathname === "/events", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    // Send the real request to the real API, wait until its committed response
    // arrives, then lose only the first acknowledgement to the browser.
    const response = await route.fetch({ maxRetries: 0 });
    const result = await response.json() as Created;
    creates.push({ key: route.request().headers()["idempotency-key"], body: route.request().postData(), status: response.status(), result });
    if (creates.length === 1) return route.abort("failed");
    return route.fulfill({ response });
  });

  await page.goto("/events/new?event_studio_map_v1=1&m04=0#review");
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title, { timeout: 15_000 });
  // The real catalog must have arrived; wait for the actual selected artist card.
  await expect(page.getByRole("button", { name: `Артист: ${artist!.name} — изменить` })).toBeVisible({ timeout: 15_000 });
  if ((page.viewportSize()?.width ?? 1440) <= 390) {
    await expect(page.getByRole("button", { name: "Отправить заявку" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Не удалось подтвердить создание события" })).toBeVisible({ timeout: 15_000 });
  expect(creates).toHaveLength(1);
  const first = creates[0];
  expect(first.status).toBe(200);
  expect(first.key).toBeTruthy();
  expect(first.result.replayed).toBe(false);
  expect(first.result.requirements).toHaveLength(1);
  expect(first.result.requirements[0]).toMatchObject({ category_code: artist!.category, qty: 1 });
  expect((await readEvents()).items).toEqual([expect.objectContaining({ id: first.result.id, title: draft.title, status: "Draft" })]);
  expect(requestPosts).toBe(0);
  const pending = await page.evaluate(key => JSON.parse(sessionStorage.getItem(`${key}:pending`) || "{}"), SUBMIT_KEY);
  expect(pending).toMatchObject({
    key: first.key, actorId: customer.user_id, orgId: org.id, body: first.body,
    requests: [{ resource_type: "artist", resource_id: artist!.id, category_code: artist!.category }],
  });

  await page.reload();
  await expect(page.getByLabel("Название события")).toHaveValue(draft.title);
  if ((page.viewportSize()?.width ?? 1440) <= 390) {
    await expect(page.getByRole("button", { name: "Отправить заявку" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await page.getByRole("button", { name: "Отправить заявку" }).click();
  const alert = page.getByRole("alert").filter({ hasText: unconfirmed });
  await expect(alert).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("link", { name: "Открыть событие" })).toHaveAttribute("href", `/events/${first.result.id}`);
  if ((page.viewportSize()?.width ?? 1440) <= 390) {
    await expect(page.getByRole("link", { name: "Открыть событие" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  await expect(page).toHaveURL(/\/events\/new/);
  await expect(page.getByText("Заявка отправлена", { exact: true })).toHaveCount(0);
  expect(creates).toHaveLength(2);
  expect(creates[1]).toEqual({ ...first, result: { ...first.result, replayed: true } });
  expect(requestPosts).toBe(0);
  expect(await page.evaluate(key => sessionStorage.getItem(`${key}:complete`), SUBMIT_KEY)).toBeNull();

  // Read back from the real backend under the synthetic organization's credentials.
  expect((await readEvents()).items).toEqual([expect.objectContaining({ id: first.result.id, title: draft.title, status: "Draft" })]);
  const stored = await getJson<{ id: string; status: string; requirements: Created["requirements"]; requests: unknown[] }>(
    request, `/events/${first.result.id}`, customer.token, org.id,
  );
  expect(stored).toMatchObject({ id: first.result.id, status: "Draft", requests: [] });
  expect(stored.requirements).toHaveLength(1);
  expect(stored.requirements[0]).toMatchObject({ id: first.result.requirements[0].id, category_code: artist!.category, qty: 1 });

  await page.reload();
  await expect(alert).toBeVisible();
  await expect(page.getByRole("link", { name: "Открыть событие" })).toHaveAttribute("href", `/events/${first.result.id}`);
  if ((page.viewportSize()?.width ?? 1440) <= 390) {
    await expect(page.getByRole("link", { name: "Открыть событие" })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }
  expect(creates).toHaveLength(2);
  expect(requestPosts).toBe(0);
}

test("real committed event with lost HTTP acknowledgement replays once and never claims request delivery", checkLostAcknowledgement);
test.describe("mobile 320×568 viewport", () => {
  test.use({ viewport: { width: 320, height: 568 } });
  test("real committed event with lost HTTP acknowledgement replays once and never claims request delivery", checkLostAcknowledgement);
});
