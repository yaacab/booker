import { expect, test } from "@playwright/test";
import { API_BASE, getJson, injectSession, postJson, register } from "./helpers";

test("M04 reduced-motion finale shows the same full-frame success as normal", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const frames = [];
  const artPath = "/event-studio/interiors/";
  const formats = ["private", "wedding", "corporate", "birthday", "concert", "other"] as const;
  const scenarios = [
    { mode: "no-preference", format: "private", title: "Частная вечеринка", missing: false, width: 390, height: 844 },
    { mode: "reduce", format: "private", title: "Частная вечеринка", missing: false, width: 390, height: 844 },
    { mode: "reduce", format: "wedding", title: "Свадьба", missing: false, width: 1440, height: 900 },
    { mode: "reduce", format: "concert", title: "Концерт", missing: true, width: 320, height: 740 },
  ] as const;
  for (const { mode, format, title, missing, width, height } of scenarios) {
    const suffix = `${Date.now()}-${mode}-${format}`;
    const chosenArt = `${artPath}finale-${format}.webp`;
    const expectedArt = missing ? `${artPath}finale-fallback.svg` : chosenArt;
    const customer = await register(request, `m04-finale-${suffix}@booker.test`, "M04 finale test");
    const org = await postJson<{ id: string }>(request, "/orgs", customer.token, { name: `M04 finale ${suffix}`, kind: "customer" });
    const catalog = await getJson<{ items: { id: string; name: string }[] }>(request, "/catalog/search?city=Москва&category=dj", customer.token, org.id);
    const artist = catalog.items.find(item => item.name === "DJ Nova")!;
    const profile = await getJson<{ slots: { status: string; starts_at: string }[] }>(request, `/artists/${artist.id}`, customer.token, org.id);
    const day = profile.slots.find(s => s.status === "open" && new Date(s.starts_at).getTime() > Date.now())!.starts_at.slice(0, 10);
    const draft = {
      title, kind: title, city: "Москва", date: day,
      startsAt: "17:00", endsAt: "23:00", guests: 80, talentIds: [artist.id], requirements: ["Звук"], version: 9,
      assemblyV5: { format, date: Number(day.slice(-2)), dateISO: day, time: "17:00", city: "Москва",
        guests: 80, artists: [artist.id], venue: null, venueDeferred: true, rider: { matches: 0, open: 1, requirements: ["Звук"] }, budget: 50000 },
    };
    const context = await browser.newContext({ baseURL, viewport: { width, height }, reducedMotion: mode, serviceWorkers: "block",
      proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      // All remote images are synthetic (no real assets); all other non-loopback traffic is denied.
      let oldFinaleRequests = 0, missingRequests = 0;
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(baseURL!).origin && url.pathname === chosenArt && missing) {
          missingRequests++;
          return route.fulfill({ status: 404 });
        }
        if (url.origin === new URL(API_BASE).origin || url.origin === new URL(baseURL!).origin) return route.continue();
        if (url.hostname === "images.unsplash.com" && route.request().resourceType() === "image") {
          if (url.pathname === "/photo-1470229722913-7c0e2dbbafd3" && url.searchParams.get("w") === "1600") oldFinaleRequests++;
          return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#473b31"/><circle cx="200" cy="150" r="70" fill="#bc8e5f"/></svg>' });
        }
        return route.abort();
      });
      const page = await context.newPage();
      await injectSession(page, customer.token, org.id);
      await page.evaluate(value => localStorage.setItem("booker.eventStudioMapDraft", JSON.stringify({ draft: value, savedAt: new Date().toISOString() })), draft);
      await page.goto("/events/new");
      await expect(page.locator("#m4.is-ready .m4-send")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText(/DJ Nova/).first()).toBeAttached();
      if (mode === "no-preference") {
        const decoded = await page.evaluate(async (sources) => {
          return Promise.all(sources.map(async (src) => {
            const image = new Image();
            image.src = src;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 16;
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(image, 0, 0, 16, 16);
            const pixels = ctx.getImageData(0, 0, 16, 16).data;
            const colors = new Set(Array.from({ length: 256 }, (_, i) => pixels.slice(i * 4, i * 4 + 3).join(",")));
            return { width: image.naturalWidth, height: image.naturalHeight, colors: colors.size };
          }));
        }, formats.map(key => `${artPath}finale-${key}.webp`));
        expect(decoded).toHaveLength(6);
        for (const image of decoded) {
          expect([image.width, image.height]).toEqual([1536, 1024]);
          expect(image.colors).toBeGreaterThan(100);
        }
      }
      await page.waitForTimeout(850);
      // Observe WAAPI explicitly; do not replace or disable any animation in the app.
      await page.evaluate(() => {
        const original = Element.prototype.animate;
        const calls: number[] = [];
        (window as typeof window & { finaleAnimationDurations: number[] }).finaleAnimationDurations = calls;
        Element.prototype.animate = function (keyframes, options) {
          if (this.closest(".m4-fin")) calls.push(typeof options === "number" ? options : Number(options?.duration ?? 0));
          return original.call(this, keyframes, options);
        };
      });
      const created = page.waitForResponse(response => response.url() === `${API_BASE}/events` && response.request().method() === "POST");
      const selectedRequest = page.waitForResponse(response => new URL(response.url()).origin === new URL(API_BASE).origin &&
        /^\/events\/[^/]+\/requests$/.test(new URL(response.url()).pathname) && response.request().method() === "POST");
      await page.locator(".m4-send").click();
      const response = await created;
      expect(response.status()).toBe(200);
      const event = await response.json() as { id: string };
      expect((await selectedRequest).status()).toBe(200);
      await expect(page.getByRole("heading", { name: "Заявка отправлена", exact: true })).toBeVisible({ timeout: 12_000 });
      const open = page.getByRole("button", { name: "Перейти в событие →" });
      await expect(open).toBeVisible();
      await page.waitForTimeout(mode === "reduce" ? 100 : 650);
      const settled = await page.evaluate(() => {
        const fin = document.querySelector(".m4-fin")!;
        const image = fin.querySelector(".m4-fin-img:not(.is-muted)")!;
        const r = image.getBoundingClientRect();
        return { viewport: [innerWidth, innerHeight], documentWidth: document.documentElement.scrollWidth,
          rect: [r.left, r.top, r.right, r.bottom],
          clip: getComputedStyle(fin).clipPath,
          overlayArt: Array.from(fin.querySelectorAll<HTMLElement>(".m4-fin-img"), layer => layer.style.backgroundImage),
          // The dev Strict Mode can leave inert SVG groups; check only the visible assembly.
          puzzleArt: Array.from(document.querySelectorAll(".m4-svg image.m4-muted"))
            .filter(layer => Number(getComputedStyle(layer).opacity) > 0.9)
            .map(layer => layer.getAttribute("href")),
          ink: getComputedStyle(document.querySelector(".m4-fin-text h1")!).color,
          primary: getComputedStyle(document.querySelector(".m4-fin-go")!).backgroundColor,
          motions: (window as typeof window & { finaleAnimationDurations: number[] }).finaleAnimationDurations,
          buttons: Array.from(document.querySelectorAll(".m4-fin-act button")).map(button => {
            const b = button.getBoundingClientRect(), hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
            return { text: button.textContent, hit: button === hit || button.contains(hit) };
          }) };
      });
      console.log(JSON.stringify({ mode, format, missing, oldFinaleRequests, settled }));
      await page.screenshot({ path: info.outputPath(`${format}-${mode}-final.png`) });
      expect(oldFinaleRequests).toBe(0);
      if (missing) expect(missingRequests).toBeGreaterThan(0);
      expect(settled.puzzleArt).toEqual(Array(8).fill(expectedArt));
      expect(settled.ink).toBe("rgb(255, 250, 240)");
      expect(settled.primary).toBe("rgba(255, 250, 242, 0.95)");
      expect(settled.overlayArt).toEqual(Array(2).fill(`url("${expectedArt}")`));
      expect(settled.documentWidth).toBe(settled.viewport[0]);
      expect(settled.buttons).toEqual([{ text: "Перейти в событие →", hit: true }, { text: "На главную", hit: true }]);
      expect(settled.rect[0]).toBeLessThanOrEqual(0);
      expect(settled.rect[1]).toBeLessThanOrEqual(0);
      expect(settled.rect[2]).toBeGreaterThanOrEqual(settled.viewport[0]);
      expect(settled.rect[3]).toBeGreaterThanOrEqual(settled.viewport[1]);
      if (mode === "reduce") expect(settled.motions).toEqual([]);
      else expect(settled.motions.sort((a, b) => a - b)).toEqual([1100, 1150, 1150, 1150, 1300]);
      if (format === "private") frames.push(settled.rect);
      await open.click();
      await expect(page).toHaveURL(new RegExp(`/events/${event.id}$`));
    } finally { await context.close(); }
  }
  for (let i = 0; i < 4; i++) expect(Math.abs(frames[0][i] - frames[1][i])).toBeLessThan(2);
});
