import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("Home preserves the animated composition and makes role and no-image states usable", async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  for (const [width, height, mode, edition, photos] of [
    [1440, 900, "no-preference", "light", "synthetic"],
    [390, 844, "no-preference", "light", "unavailable"],
    [390, 844, "reduce", "black", "unavailable"],
  ] as const) {
    const label = `home-${width}-${mode}`;
    const context = await browser.newContext({ baseURL, viewport: { width, height }, reducedMotion: mode, serviceWorkers: "block",
      proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      let intercepted = 0;
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(API_BASE).origin || url.origin === new URL(baseURL!).origin) return route.continue();
        if (url.hostname === "images.unsplash.com" && route.request().resourceType() === "image") {
          intercepted++;
          if (photos === "synthetic") return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#ab967a"/><circle cx="200" cy="150" r="70" fill="#76634e"/></svg>' });
        }
        return route.abort();
      });
      await context.addInitScript(value => localStorage.setItem("booker.edition", value), edition);
      const page = await context.newPage();
      // It is already 1 February in Moscow while UTC is still 31 January.
      await page.clock.setFixedTime(new Date("2028-01-31T22:00:00Z"));
      await page.goto("/");
      await expect(page.locator(".bk-root")).toBeVisible({ timeout: 20_000 });
      if (mode === "no-preference") await expect(page.locator(".bk-intro")).toBeVisible();
      await expect(page.locator(".bk-ready")).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(350);
      const ready = await page.evaluate(() => {
        const calendar = document.querySelector(".bk-unified .bk-cal")!;
        const photos = Array.from(document.querySelectorAll<HTMLImageElement>(".bk-live-home img"));
        const hidden = (e: Element) => getComputedStyle(e).visibility === "hidden" || getComputedStyle(e).display === "none" || getComputedStyle(e).opacity === "0";
        return { month: calendar.querySelector(".bk-cal-head b")!.textContent, label: calendar.querySelector(".bk-kicker")!.textContent,
          days: Array.from(calendar.querySelectorAll(".bk-cal-grid span:not(.m)")).map(d => Number(d.textContent)),
          selected: calendar.querySelector(".bk-cal-grid .on")?.textContent,
          loaded: photos.filter(i => i.complete && i.naturalWidth > 0).length,
          brokenVisible: photos.filter(i => i.complete && i.naturalWidth === 0 && !hidden(i)).length,
          broken: photos.filter(i => i.complete && i.naturalWidth === 0).length,
          satellitesVisible: [...document.querySelectorAll(".bk-sat image")].filter(i => !hidden(i)).length,
          pieceCount: document.querySelectorAll(".bk-piece").length, documentWidth: document.documentElement.scrollWidth,
          background: getComputedStyle(document.querySelector(".bk-live-home")!).backgroundColor };
      });
      console.log(JSON.stringify({ label, stage: "ready", intercepted, ready }));
      await page.screenshot({ path: info.outputPath(`${label}-ready.png`) });
      expect.soft(ready.month, "Moscow current month").toBe("Февраль 2028");
      expect.soft(ready.label, "illustrative calendar label").toMatch(/пример/i);
      expect.soft(ready.days, "leap February days").toEqual(Array.from({ length: 29 }, (_, i) => i + 1));
      expect.soft(ready.selected, "illustrative current day").toBe("1");
      expect.soft(ready.pieceCount).toBe(12);
      expect.soft(ready.documentWidth).toBe(width);
      expect.soft(ready.background).toBe("rgb(242, 237, 229)");
      expect.soft(intercepted).toBeGreaterThan(0);
      if (photos === "synthetic") expect.soft(ready.loaded).toBeGreaterThan(0);
      else {
        expect.soft(ready.broken).toBeGreaterThan(0);
        expect.soft(ready.brokenVisible, "failed image placeholders must not show browser icons").toBe(0);
        expect.soft(ready.satellitesVisible, "failed SVG satellite images must be hidden").toBe(0);
      }
      await page.evaluate(() => {
        const phases: string[] = [];
        (window as typeof window & { scenePhases: string[] }).scenePhases = phases;
        const root = document.querySelector(".bk-root")!;
        new MutationObserver(() => phases.push(root.className)).observe(root, { attributes: true, attributeFilter: ["class"] });
      });
      await page.getByRole("button", { name: "Начать", exact: true }).click();
      await page.waitForTimeout(400);
      if (mode === "reduce") {
        expect.soft(await page.locator(".bk-root").getAttribute("class"), "reduced motion skips departing pieces").toContain("bk-reg");
      } else {
        expect.soft(await page.locator(".bk-root").getAttribute("class"), "ordinary transition preserved").toContain("bk-transition");
        await page.screenshot({ path: info.outputPath(`${label}-transition.png`) });
      }
      await expect(page.locator(".bk-reg")).toBeVisible({ timeout: 10_000 });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(400);
      const role = await page.evaluate(() => {
        const phases = (window as typeof window & { scenePhases: string[] }).scenePhases;
        const read = (e: Element) => {const r = e.getBoundingClientRect(), h = document.elementFromPoint(r.x + r.width/2, r.y + r.height/2); return { rect: [r.x,r.y,r.width,r.height], hit: e === h || e.contains(h) };};
        return { phases, roles: [...document.querySelectorAll(".bk-role-inner")].map(read), nav: [...document.querySelectorAll(".bk-live-nav a")].map(read) };
      });
      console.log(JSON.stringify({ label, stage: "roles", role }));
      expect.soft(role.phases.some(p => p.includes("bk-transition"))).toBe(mode === "no-preference");
      expect.soft(role.roles.every(r => r.hit)).toBeTruthy();
      expect.soft(role.nav.every(r => r.hit)).toBeTruthy();
      await page.screenshot({ path: info.outputPath(`${label}-roles.png`) });
      if (width === 390) {
        await page.mouse.move(300,700); await page.mouse.wheel(0,400); await page.waitForTimeout(350);
        const lower = await page.evaluate(() => {
          const root = document.querySelector(".bk-reg")!, legal = document.querySelector(".bk-reg-legal")!, nav = document.querySelector(".bk-live-nav")!;
          const n = nav.getBoundingClientRect(), l = legal.getBoundingClientRect(), h = document.elementFromPoint(l.x + l.width/2,l.y + l.height/2);
          const headings = [...document.querySelectorAll(".bk-reg-head h2,.bk-reg-head p")].map(e=>e.getBoundingClientRect());
          const overlap = headings.some(r => Math.min(n.bottom,r.bottom) > Math.max(n.top,r.top,0) && Math.min(n.right,r.right) > Math.max(n.left,r.left,0));
          return { scrollTop: root.scrollTop, navTop: n.top, navBottom: n.bottom, overlap, legalHit: h===legal || legal.contains(h), legalHref:legal.getAttribute("href") };
        });
        console.log(JSON.stringify({ label, stage: "lower", lower }));
        expect.soft(lower.scrollTop).toBeGreaterThan(0);
        expect.soft(lower.overlap, "navigation must not overlay the role heading while scrolling").toBe(false);
        expect.soft(lower.legalHit).toBe(true);
        expect.soft(lower.legalHref).toBe("/legal");
        await page.screenshot({ path: info.outputPath(`${label}-roles-lower.png`) });
      }
    } finally { await context.close(); }
  }
});
