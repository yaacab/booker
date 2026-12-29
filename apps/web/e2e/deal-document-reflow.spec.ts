import { expect, test } from "@playwright/test";
import { API_BASE, apiHealth, getJson, injectSession, postJson, seedNegotiation } from "./helpers";

test("Deal Room document draft wraps long content without altering the text or overflowing the viewport", async ({ browser, request, baseURL }, testInfo) => {
  test.setTimeout(90_000);
  test.skip(!(await apiHealth(request)), "API недоступен");
  const startsAt = new Date(Date.now() + 45 * 86400_000).toISOString();
  const endsAt = new Date(Date.parse(startsAt) + 4 * 3600_000).toISOString();
  const seed = await seedNegotiation(request, { slotStartsAt: startsAt, slotEndsAt: endsAt });
  const org = seed.customer.orgId;
  await postJson(request, `/offers/${seed.offerId}/ack`, seed.owner.token, { side: "supplier", quote_id: seed.quoteId }, seed.owner.orgId);
  await postJson(request, `/offers/${seed.offerId}/ack`, seed.customer.token, { side: "customer", quote_id: seed.quoteId }, org);
  await postJson(request, `/bookings/${seed.bookingId}/hold`, seed.customer.token, {}, org);
  // Synthetic draft only. Providers are disabled; no challenges/OTP are read,
  // displayed, entered or signed; no payment or actual legal agreement.
  const draft = await postJson<{ id: string; body: string }>(request, `/bookings/${seed.bookingId}/contract`, seed.customer.token, {}, org);
  expect(draft.body.length).toBeGreaterThan(200);
  expect(draft.body.match(/\S{36,}/)).not.toBeNull();
  const read = () => getJson<{ contract: { id: string; body: string; customer_signed: boolean; supplier_signed: boolean } }>(request, `/deal-room/${seed.bookingId}`, seed.customer.token, org);
  expect((await read()).contract).toMatchObject({ id: draft.id, body: draft.body, customer_signed: false, supplier_signed: false });

  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  try {
    await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
      const u = new URL(route.request().url());
      if (u.origin === new URL(API_BASE).origin && u.pathname === "/notifications")
        return route.fulfill({ status: 200, json: { items: [] } });
      return [new URL(API_BASE).origin, new URL(baseURL!).origin].includes(u.origin) ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await injectSession(page, seed.customer.token, org);
    await page.goto(`/deals/${seed.bookingId}`);
    await expect(page.getByTestId("deal-room-accents")).toBeVisible({ timeout: 15000 });
    const tab = page.getByRole("tab", { name: "Документы" });
    await tab.click();
    const panel = page.getByRole("tabpanel", { name: "Документы" });
    const pre = panel.locator("pre");
    await expect(pre).toBeVisible();
    expect(await pre.textContent()).toBe(draft.body);

    for (const width of [390, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.waitForTimeout(150);
      const sizes = await pre.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return {
          viewport: innerWidth, document: document.documentElement.scrollWidth,
          preClient: element.clientWidth, preScroll: element.scrollWidth,
          left: rect.left, right: rect.right, font: style.fontSize, whiteSpace: style.whiteSpace,
          overflowWrap: style.overflowWrap,
        };
      });
      console.log(JSON.stringify({ width, ...sizes, textLength: draft.body.length }));
      // Capture the real viewport after scrolling the panel into view.
      await panel.evaluate(el => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 100));
      await page.screenshot({ path: testInfo.outputPath(`document-draft-${width}.jpg`), type: "jpeg", quality: 90 });
      expect(sizes.document).toBe(width);
      expect(sizes.preScroll).toBeLessThanOrEqual(sizes.preClient + 1);
      expect(sizes.right).toBeLessThanOrEqual(width);
      expect(sizes.left).toBeGreaterThanOrEqual(0);
      expect(sizes.whiteSpace).toBe("pre-wrap");
      // Selection retains original text, including whitespace: no truncation/hidden content.
      const selected = await pre.evaluate(element => {
        const selection = window.getSelection()!;
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
        const text = selection.toString();
        const raw = range.toString();
        selection.removeAllRanges();
        return { text, raw };
      });
      expect(selected.raw).toBe(draft.body);
      // Chromium's native selection may omit the terminal newline in a pre.
      // All content, including interior whitespace and line endings, is unchanged.
      expect([draft.body, draft.body.endsWith("\n") ? draft.body.slice(0, -1) : draft.body]).toContain(selected.text);
    }
    // Existing keyboard tab navigation still works, without any signature/action.
    await tab.focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Платежи" })).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(tab).toBeFocused();
    await expect(pre).toBeVisible();
    expect(await pre.textContent()).toBe(draft.body);
    expect((await read()).contract).toMatchObject({ id: draft.id, body: draft.body, customer_signed: false, supplier_signed: false });
  } finally {
    await context.close();
  }
});
