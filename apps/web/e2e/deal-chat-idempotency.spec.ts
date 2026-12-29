import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, seedNegotiation } from "./helpers";

test("Deal Room chat sends stable idempotency keys, preserving the draft after a lost acknowledgement", async ({ browser, request, baseURL }) => {
  test.setTimeout(90_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const startsAt = new Date(Date.now() + 43 * 86400_000).toISOString();
  const endsAt = new Date(Date.parse(startsAt) + 4 * 3600_000).toISOString();
  const seed = await seedNegotiation(request, { slotStartsAt: startsAt, slotEndsAt: endsAt });
  const org = seed.customer.orgId;
  const chatPath = `/deal-room/${seed.bookingId}/messages`;
  const read = () => getJson<{ messages: { id: string; body: string }[] }>(request, `/deal-room/${seed.bookingId}`, seed.customer.token, org);
  const prior = (await read()).messages.length;
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  try {
    await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
      const u = new URL(route.request().url());
      return [new URL(API_BASE).origin, new URL(baseURL!).origin].includes(u.origin) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await injectSession(page, seed.customer.token, org);
    await page.goto(`/deals/${seed.bookingId}`);
    await expect(page.getByTestId("deal-room-accents")).toBeVisible({ timeout: 15000 });
    await page.getByRole("tab", { name: "Чат" }).click();
    const input = page.getByRole("textbox", { name: "Сообщение участникам сделки" });
    const send = page.locator(".chat-compose").getByRole("button", { name: "Отправить" });

    type Post = { body: string; idempotency_key?: string };
    const posts: Post[] = [];
    const serverResults: { id: string; idempotent: boolean }[] = [];
    let mode: "normal" | "lost" | "before" = "normal";
    await page.route(API_BASE + chatPath, async route => {
      if (route.request().method() !== "POST") return route.continue();
      posts.push(route.request().postDataJSON() as Post);
      if (mode === "before") {
        await route.fulfill({ status: 503, json: { detail: "Synthetic request failure before write" } });
        return;
      }
      const response = await route.fetch();
      if (response.ok()) serverResults.push(await response.json());
      if (mode === "lost" && response.ok()) {
        // Real local API has already committed. Only the response is withheld.
        await route.fulfill({ status: 503, json: { detail: "Synthetic acknowledgement lost after commit" } });
      } else await route.fulfill({ response });
    });

    const submit = async (text: string, status: number) => {
      await input.fill(text);
      const received = page.waitForResponse(r => r.url() === API_BASE + chatPath && r.request().method() === "POST");
      await send.click();
      expect((await received).status()).toBe(status);
    };

    const message = "E2E Уточните время монтажа";
    await submit(message, 200);
    await expect(page.getByRole("tab", { name: "Чат" })).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveValue("");
    await expect(page.locator(".msg.chat").filter({ hasText: message })).toHaveCount(1);
    expect(posts[0].idempotency_key).toBeTruthy();
    expect(serverResults[0].idempotent).toBe(false);
    expect((await read()).messages.length).toBe(prior + 1);

    // Same text in a later intentional send is a new logical message.
    mode = "lost";
    await submit(message, 503);
    const actionError = page.locator(".deal-page-body > p").filter({ hasText: "Сервис временно недоступен. Попробуйте ещё раз позже." });
    await expect(actionError).toBeVisible();
    await expect(input).toHaveValue(message);
    await expect(send).toBeEnabled();
    expect(posts[1].idempotency_key).toBeTruthy();
    expect(posts[1].idempotency_key).not.toBe(posts[0].idempotency_key);
    expect(serverResults[1].idempotent).toBe(false);
    expect((await read()).messages.length).toBe(prior + 2);

    mode = "normal";
    const retried = page.waitForResponse(r => r.url() === API_BASE + chatPath && r.request().method() === "POST");
    const refreshed = page.waitForResponse(r => r.url() === `${API_BASE}/deal-room/${seed.bookingId}` && r.request().method() === "GET");
    await send.click();
    expect((await retried).status()).toBe(200);
    expect((await refreshed).status()).toBe(200);
    await expect(actionError).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Чат" })).toHaveAttribute("aria-selected", "true");
    await expect(input).toHaveValue("");
    await expect(page.locator(".msg.chat").filter({ hasText: message })).toHaveCount(2);
    expect(posts[2]).toEqual(posts[1]);
    expect(serverResults[2]).toEqual({ id: serverResults[1].id, idempotent: true });
    expect((await read()).messages.length).toBe(prior + 2);

    // A deliberate content edit after failure starts a new attempt.
    mode = "before";
    await submit("E2E Старый текст", 503);
    await expect(input).toHaveValue("E2E Старый текст");
    await expect(send).toBeEnabled();
    expect((await read()).messages.length).toBe(prior + 2);
    mode = "normal";
    await submit("E2E Уточнённый текст", 200);
    await expect(input).toHaveValue("");
    await expect(page.locator(".msg.chat").filter({ hasText: "E2E Уточнённый текст" })).toHaveCount(1);
    expect(posts[4].idempotency_key).toBeTruthy();
    expect(posts[4].idempotency_key).not.toBe(posts[3].idempotency_key);
    expect((await read()).messages.length).toBe(prior + 3);
    expect(posts).toHaveLength(5);
  } finally {
    await context.close();
  }
});
