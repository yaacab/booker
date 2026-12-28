import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const roles = [
  { kind: "customer", route: "/cabinet/customer", links: ["/events/new", "/search?kind=artist", "/briefs"] },
  { kind: "artist", route: "/cabinet/performer", links: ["/cabinet/performer/requests", "/cabinet/performer/calendar", "/briefs", "/cabinet/performer/services"] },
  { kind: "venue", route: "/cabinet/venue", links: ["/cabinet/venue/requests", "/cabinet/venue/halls", "/cabinet/venue/calendar"] },
] as const;

// Browser-only read fixture: exercise the real dashboard UI without creating
// accounts/events/requests or relying on mutable shared demo seed state.
for (const role of roles) for (const filled of [false, true]) {
  test(`${role.kind} dashboard ${filled ? "filled" : "empty"}: actions, responsive geometry and truthful metrics`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const web = new URL(baseURL!);
    const api = new URL(API_BASE);
    expect(web.hostname).toBe("127.0.0.1");
    expect(api.hostname).toBe("127.0.0.1");
    const kind = role.kind;
    const id = `review-${kind}`;
    const future = new Date(Date.now() + 5 * 86400000).toISOString();
    const event = { id: "review-event", title: "Тестовое событие", city: "Москва", status: "RequestSent", event_date: future, requirements: [], requests: [] };
    const request = { id: "review-request", event_title: "Тестовая заявка", status: "RequestSent", event_date: future, offer_id: null, booking_id: null, slot_id: null, honorarium_rub: 10000, customer_name: "Тестовый заказчик", guest_count: 80 };
    const publication = { publication_enabled: false, publication_eligible: false, publication_state_version: 0, publication_reason_codes: [] };

    function response(path: string): unknown {
      switch (path) {
        case "/me": return { id: "review-user", full_name: "Тестовый пользователь", email: "review@example.invalid", organizations: [{ id, name: `Тест ${kind}`, kind, role: "owner" }], active_organization_id: id, is_platform_admin: false };
        case "/events": return { items: kind === "customer" && filled ? [event] : [] };
        case "/events/review-event": return event;
        case "/requests": return { items: kind !== "customer" && filled ? [request] : [] };
        case "/artists/review-artist": return { id, name: "Тестовый артист", category: "dj", city: "Москва", verified: false, media_url: null, rider: {}, tariffs: [], slots: [], ...publication };
        case "/venues/review-venue": return { id, name: "Тестовая площадка", city: "Москва", photos: [], halls: [{ id: "review-hall", name: "Тестовый зал", capacity: 80 }], tariffs: [], slots: [], ...publication };
      }
      if (path.endsWith("/supply-completeness")) return { applicable: true, score: 50, items: [{ id: "profile", label: "Профиль", done: true }, { id: "calendar", label: "Календарь", done: false }], resource_type: kind, resource_id: id, ...publication };
      if (path.endsWith("/calendar-targets")) return { items: kind === "artist"
        ? [{ resource_type: "artist", resource_id: id, label: "Тестовый артист" }]
        : kind === "venue" ? [{ resource_type: "hall", resource_id: "review-hall", venue_id: id, label: "Тестовый зал" }] : [] };
      if (path.endsWith("/reputation")) return { review_count: 0, show_rating: false };
      return { items: [] };
    }

    for (const width of [320, 390, 430, 1440]) {
      const context = await browser.newContext({ baseURL, viewport: { width, height: width === 1440 ? 900 : 844 }, reducedMotion: "reduce", serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
      try {
        const writes: string[] = [];
        await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
          const req = route.request(), url = new URL(req.url());
          if (url.origin === api.origin) {
            const headers = { "Access-Control-Allow-Origin": web.origin, "Access-Control-Allow-Headers": "authorization,content-type,x-booker-org", "Access-Control-Allow-Methods": "GET,OPTIONS" };
            if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
            if (req.method() !== "GET") {
              if (url.pathname !== "/analytics/events") writes.push(`${req.method()} ${url.pathname}`);
              return route.fulfill({ status: 405, headers, json: { detail: "Read-only synthetic fixture" } });
            }
            return route.fulfill({ headers, json: response(url.pathname) });
          }
          return url.origin === web.origin ? route.continue() : route.abort();
        });
        await context.addInitScript(({ origin, id }) => {
          if (location.origin !== origin) return;
          localStorage.setItem("booker.token", "visual-dashboard-fixture");
          localStorage.setItem("booker.org", id);
        }, { origin: web.origin, id });
        const page = await context.newPage();
        await page.goto(role.route, { waitUntil: "domcontentloaded" });
        const main = page.locator("main.cabinet-reference");
        const actions = main.locator(":scope > .cabinet-hero > .cabinet-hero-actions > .btn");
        await expect(actions.first()).toHaveAttribute("href", role.links[0], { timeout: 15000 });
        await expect(main.locator(".cabinet-metric").filter({ hasText: kind === "customer" ? "Ближайшие события" : "Новые заявки" }).locator(".cabinet-metric-value")).toHaveText(filled ? "1" : "0");
        if (kind !== "customer") await expect(main).toContainText("50%");
        if (filled) await expect(main).toContainText(kind === "customer" ? event.title : request.event_title);
        await page.evaluate(() => document.fonts.ready);
        const geometry = await actions.evaluateAll(elements => elements.map(el => {
          const r = el.getBoundingClientRect();
          return { primary: !el.classList.contains("secondary"), bg: getComputedStyle(el).backgroundColor, left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height };
        }));
        expect(geometry[0].primary).toBe(true);
        expect(geometry.filter(a => a.primary)).toHaveLength(1);
        for (const [i, a] of geometry.entries()) {
          expect(a.bg).toBe(a.primary ? "rgb(28, 25, 21)" : "rgb(251, 248, 243)");
          expect(a.height).toBeGreaterThanOrEqual(44);
          expect(a.left).toBeGreaterThanOrEqual(0);
          expect(a.right).toBeLessThanOrEqual(width);
          for (const b of geometry.slice(i + 1)) expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
        }
        const links = await page.locator("a[href]").evaluateAll(elements => elements.map(el => el.getAttribute("href")));
        expect(links).toEqual(expect.arrayContaining([...role.links]));
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
        if (width < 700) {
          const empty = await main.locator("p.dashboard-empty").evaluateAll(elements => elements.map(el => ({ padding: parseFloat(getComputedStyle(el).paddingTop), minHeight: parseFloat(getComputedStyle(el).minHeight) })));
          for (const item of empty) { expect(item.padding).toBeLessThanOrEqual(12); expect(item.minHeight).toBe(0); }
        }
        await actions.first().focus();
        expect(await actions.first().evaluate(el => {
          const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return document.activeElement === el && (el === hit || el.contains(hit));
        })).toBe(true);
        expect(writes).toEqual([]);
      } finally { await context.close(); }
    }
  });
}
