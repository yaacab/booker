import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("Control Room emphasizes truthful facts and one next action, with scroll-away mobile chrome", async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const date = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const eventId = "control-room-hierarchy-fixture";
  const event = {
    id: eventId, title: "Юбилей · Северная терраса", status: "Draft", city: "Москва",
    event_date: date + "T17:00:00+03:00", guest_count: 80, organization_id: "org-fixture",
    budget_rub: 200000, notes: "Монтаж до 18:00",
    requirements: [{ id: "dj", category_code: "dj", qty: 1, role_label: "DJ", required: true }, { id: "venue", category_code: "venue", qty: 1, role_label: "Площадка", required: true }],
  };
  const req = { id: "dj-request", resource_name: "DJ Nova", resource_type: "artist", resource_id: "artist-fixture", requirement_id: "dj", booking_id: "dj-deal", status: "Negotiation", quote_id: "quote-fixture", offer_total_rub: 90000 };
  const evidence = (state: string, current: number|null, accepted: number|null = null, contracted: number|null = null) => ({
    state, currency:"RUB", current_offer_rub:current, accepted_offer_rub:accepted, contracted_rub:contracted,
  });
  const venue = { id: "venue-request", resource_name: "Клуб Сигнал", resource_type: "venue", resource_id: "venue-fixture", requirement_id: "venue", booking_id: "venue-deal", status: "Confirmed", quote_id: "venue-quote", booking_status: "Confirmed", offer_total_rub: 60000, estimate:evidence("confirmed",60000,60000,60000) };
  const snapshot = (dj: number, venue: number, blockers: unknown[] = []) => ({ state: dj + venue === 2 && !blockers.length ? "ready" : "incomplete", required_total: 2, ready_total: dj + venue, missing_total: 2-dj-venue, positions:[{requirement_id:"dj", required:1, ready:dj, missing:1-dj},{requirement_id:"venue",required:1,ready:venue,missing:1-venue}],payment_blockers:blockers });
  let payload: unknown = event, failRead = false, writes = 0, viewer = false;
  for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 430, height: 932 }, { width: 1440, height: 900 }]) {
    const context = await browser.newContext({ baseURL, viewport, reducedMotion: "reduce", serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const url = new URL(route.request().url());
        if (url.origin !== new URL(API_BASE).origin) return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
        const method = route.request().method();
        const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
        if (method === "OPTIONS") return route.fulfill({ status: 204, headers });
        const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
        // The shared shell emits page.view analytics. Stub that telemetry locally,
        // but reject and count every other non-read (including booking/payment writes).
        if (url.pathname === "/analytics/events" && method === "POST") return route.fulfill({ status: 204, headers });
        if (method !== "GET") { writes++; return reply({ detail: "Unexpected mutation" }, 500); }
        if (url.pathname === "/me") return reply({ email: "fixture@booker.test", organizations: [{ id: "org-fixture", kind: "customer", role: viewer ? "viewer" : "owner", name: "Fixture" }], active_organization_id: "org-fixture" });
        if (url.pathname === "/events/" + eventId) return failRead ? reply({ detail: "Synthetic failure" }, 503) : reply(payload);
        if (url.pathname === "/events/" + eventId + "/day-status") return reply({ bookings: [], summary: { confirmed: 0, in_progress: 0, completed: 0, total: 0 } });
        return reply({ items: [] });
      });
      await context.addInitScript(() => {
        localStorage.setItem("booker.token", "synthetic-customer");
        localStorage.setItem("booker.org", "org-fixture");
      });
      const page = await context.newPage();
      const path = "/events/" + eventId;
      payload = { ...event, requirements: [], requests: [], budget_rub: null, notes: "", readiness: {state:"empty",required_total:0,ready_total:0,missing_total:0,positions:[],payment_blockers:[]} };
      await page.goto(path);
      const heading = page.getByRole("heading", { name: event.title });
      const facts = page.getByRole("region", { name: "Параметры события" });
      const action = page.getByRole("region", { name: "Ближайшее действие" });
      const readiness = page.locator(".event-readiness");
      await expect(heading).toBeVisible({ timeout: 20000 });
      await expect.soft(facts.getByText("не указан", { exact: true })).toBeVisible();
      await expect.soft(action.getByRole("button", { name: "Добавить роли" })).toBeVisible({ timeout: 1000 });
      if (await action.getByRole("button", { name: "Добавить роли" }).count()) {
        await action.getByRole("button", { name: "Добавить роли" }).click();
        await expect.soft(page.locator("#event-role-editor")).toHaveJSProperty("open", true);
      }
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      await page.screenshot({ path: info.outputPath(`${viewport.width}-empty.png`), fullPage: true });

      payload = { ...event, status: "Negotiation", requests: [{ ...req, booking_status: "DateHeld", estimate:evidence("accepted",90000,90000) }], readiness: snapshot(0,0) };
      await page.reload();
      await expect(heading).toBeVisible();
      await expect.soft(facts.getByText("до 200 000 ₽", { exact: true })).toBeVisible();
      await expect.soft(facts.getByText("пока нет", { exact: true })).toBeVisible();
      await expect.soft(facts).toContainText("Предложения: 0 · Принятые офферы: 1");
      await expect.soft(page.locator(".event-team-section")).toContainText("Оффер принят: 90 000 ₽");
      await expect.soft(facts.getByText("Монтаж до 18:00", { exact: true })).toBeVisible();
      const budget = facts.locator("dd").first();
      expect.soft(await budget.evaluate(e => parseFloat(getComputedStyle(e).fontSize))).toBeGreaterThanOrEqual(20);
      await expect.soft(readiness.getByText("0 / 2", { exact: true })).toBeVisible();
      await expect.soft(page.locator(".event-team-section").getByText("Дата удерживается — не подтверждено", { exact: true })).toBeVisible({ timeout: 1000 });
      await expect.soft(action.getByRole("link", { name: "Открыть Deal Room" })).toHaveAttribute("href", "/deals/dj-deal", { timeout: 1000 });
      await expect.soft(action.locator("a,button")).toHaveCount(1, { timeout: 1000 });
      await expect.soft(page.locator(".event-next-steps").getByText("Следующий шаг: Подберите площадку", { exact: true })).toBeVisible({ timeout: 1000 });
      const venueSearch = page.locator(".event-team-section .event-role-card").filter({ hasText: "Площадка" }).getByRole("link");
      const venueHref = new URL((await venueSearch.getAttribute("href"))!, "http://127.0.0.1");
      expect.soft(venueHref.searchParams.get("kind")).toBe("venue");
      await expect.soft(venueSearch).toHaveAccessibleName("Подобрать площадку на эту дату");
      await page.screenshot({ path: info.outputPath(`${viewport.width}-held.png`), fullPage: true });
      if (viewport.width < 768) {
        await page.evaluate(() => window.scrollTo(0, 300));
        const top = await page.locator("header.top").evaluate(e => ({ position: getComputedStyle(e).position, bottom: e.getBoundingClientRect().bottom }));
        expect.soft(top.position).not.toBe("sticky");
        expect.soft(top.bottom).toBeLessThanOrEqual(0);
        await venueSearch.focus();
        const geometry = await venueSearch.evaluate(e => {
          const r = e.getBoundingClientRect();
          const nav = document.querySelector(".bottom-nav")!.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return { hit: e === hit || e.contains(hit), width: document.documentElement.scrollWidth, bottom: r.bottom, navTop: nav.top };
        });
        expect.soft(geometry.hit).toBeTruthy();
        expect.soft(geometry.bottom).toBeLessThanOrEqual(geometry.navTop);
        expect.soft(geometry.width).toBe(viewport.width);
        await page.screenshot({ path: info.outputPath(`${viewport.width}-scrolled.png`) });
      } else {
        expect.soft(await page.locator("header.top").evaluate(e => getComputedStyle(e).position)).toBe("sticky");
      }

      payload = { ...event, status: "Confirmed", requests: [{ ...req, status: "Confirmed", booking_status: "Confirmed", estimate:evidence("confirmed",90000,90000,90000) }, venue], readiness: snapshot(1,1) };
      await page.reload(); await expect(heading).toBeVisible();
      await expect.soft(readiness.getByText("2 / 2", { exact: true })).toBeVisible();
      await expect.soft(facts.getByText("150 000 ₽", { exact: true })).toBeVisible();
      await expect.soft(page.locator(".event-team-section").getByText("Подтверждено", { exact: true })).toHaveCount(2);
      await expect.soft(action).toContainText("Все позиции подтверждены", { timeout: 1000 });
      await expect.soft(action.locator("a,button")).toHaveCount(0);
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      await page.screenshot({ path: info.outputPath(`${viewport.width}-confirmed.png`), fullPage: true });

      if (viewport.width === 390 || viewport.width === 1440) {
        payload = { ...event, requests: [{ ...req, booking_status:"Confirmed" }, venue], readiness: snapshot(1,1,[{booking_id:"dj-deal",obligation:{kind:"schedule_review",effective_state:"review_required",blocks_check_in:true}}]) };
        await page.reload(); await expect(heading).toBeVisible();
        await expect(readiness.getByText("2 / 2", { exact:true })).toBeVisible();
        await expect(action).toContainText("Проверить условия допуска к событию");
        await expect(action.getByRole("link")).toHaveAttribute("href","/deals/dj-deal");
        await expect(action).not.toContainText("Все позиции подтверждены");
        await page.screenshot({path:info.outputPath(`${viewport.width}-synthetic-blocker.png`),fullPage:true});
        payload = { ...event, requests: [{ ...req, requirement_id:null, booking_status:"Confirmed" },{...venue,booking_status:"Cancelled"}], readiness:snapshot(0,0) };
        viewer = true;
        await page.reload(); await expect(heading).toBeVisible();
        await expect(readiness.getByText("0 / 2",{exact:true})).toBeVisible();
        await expect(readiness).toContainText("Без роли: 1");
        await expect(page.getByRole("button",{name:"Редактировать состав"})).toHaveCount(0);
        await expect(action.locator("a,button")).toHaveCount(0);
        await page.screenshot({path:info.outputPath(`${viewport.width}-synthetic-unassigned-viewer.png`),fullPage:true});
        payload = { ...event, requests: [{ ...req, booking_status:"DateHeld" }], readiness:snapshot(1,0) };
        await page.reload(); await expect(heading).toBeVisible();
        await expect(readiness).toContainText("Данные готовности не подтверждены");
        await expect(readiness.locator("strong")).toHaveCount(0);
        await expect(action.getByRole("button",{name:"Повторить загрузку события"})).toBeVisible();
        viewer = false;
      }
      failRead = true;
      await page.reload();
      await expect(page.getByRole("button", { name: "Повторить загрузку события" })).toBeVisible();
      await expect.soft(action).toBeHidden();
      await expect.soft(facts).toBeHidden();
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
      await page.screenshot({ path: info.outputPath(`${viewport.width}-unavailable.png`) });
      failRead = false;
    } finally { await context.close(); }
  }
  expect(writes).toBe(0);
});
