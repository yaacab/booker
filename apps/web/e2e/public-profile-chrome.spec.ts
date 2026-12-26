import { expect, test, type Page } from "@playwright/test";

const artistId = "10101010-1010-4010-8010-101010101010";
const venueId = "20202020-2020-4020-8020-202020202020";
const hallId = "30303030-3030-4030-8030-303030303030";
const start = new Date(Date.now() + 10 * 86_400_000);
const slot = { id: "40404040-4040-4040-8040-404040404040", starts_at: start.toISOString(), ends_at: new Date(start.getTime() + 4 * 3_600_000).toISOString(), status: "open" };
const base = { city: "Москва", verified: false, facts: { note: "Синтетический профиль для проверки" }, tariffs: [], media_url: null, rider: {} };
const artist = { ...base, id: artistId, name: "DJ Nova", category: "dj", slots: [slot] };
const venue = { ...base, id: venueId, name: "Клуб Сигнал", capacity: 100, organization_id: "synthetic-venue-org", halls: [{ id: hallId, name: "Зал", capacity: 100 }], slots: [{ ...slot, hall: "Зал", hall_id: hallId }] };

async function mockReads(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/*", async route => {
    const { pathname, hostname, protocol } = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(hostname) && protocol !== "data:") return route.abort();
    const path = pathname.replace(/^\/api\//, "/");
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,OPTIONS" };
    if (route.request().method() === "OPTIONS") return route.fulfill({status: 204, headers});
    if (route.request().method() !== "GET") return route.abort();
    // The initial document and Next RSC calls must reach the actual application.
    const api = pathname.startsWith("/api/") || new URL(route.request().url()).origin === process.env.BOOKER_API_URL;
    if (!api) return route.continue();
    const reply = (json: unknown) => route.fulfill({json, headers});
    if (path === `/artists/${artistId}`) return reply(artist);
    if (path === `/venues/${venueId}`) return reply(venue);
    if (path.endsWith("/reviews")) return reply({items: []});
    return route.continue();
  });
}

async function navGeometry(page: Page, label: string) {
  const nav = page.getByRole("navigation", { name: "Мобильная навигация" });
  const active = nav.getByRole("link", { name: label, exact: true });
  await expect(active).toHaveClass(/\bon\b/);
  const g = await nav.evaluate(bar => {
    const r = bar.getBoundingClientRect(), s = getComputedStyle(bar);
    const cells = [...bar.querySelectorAll("a")].map(a => ({ r: a.getBoundingClientRect(), color: getComputedStyle(a).backgroundColor, active: a.classList.contains("on") }));
    const i = cells.findIndex(c => c.active), c = cells[i];
    const borderTop = parseFloat(s.borderTopWidth), borderBottom = parseFloat(s.borderBottomWidth);
    return { width: r.width, viewport: innerWidth, height: r.height, navTop: r.top, bottomGap: innerHeight - r.bottom,
      count: cells.filter(c=>c.active).length, activeColor: c.color,
      leftGap: c.r.left - r.left - r.width * i / 4, rightGap: r.left + r.width * (i+1) / 4 - c.r.right,
      topGap: c.r.top - r.top - borderTop, cellBottomGap: r.bottom - borderBottom - c.r.bottom,
      pad: parseFloat(getComputedStyle(bar.querySelector("a")!).paddingBottom),
      adjacentGaps: cells.slice(1).map((cell, j) => cell.r.left - cells[j].r.right),
      overflow: document.documentElement.scrollWidth > innerWidth,
    };
  });
  console.log(JSON.stringify({label,...g}));
  expect(g.width).toBe(g.viewport);
  expect(g.count).toBe(1);
  expect(g.activeColor).not.toBe("rgba(0, 0, 0, 0)");
  for (const gap of [g.leftGap, g.rightGap, g.topGap, g.cellBottomGap, g.bottomGap, ...g.adjacentGaps]) expect(Math.abs(gap)).toBeLessThanOrEqual(.5);
  expect(g.overflow).toBe(false);
  return {nav, g, active};
}

for (const width of [320,390,430,1440]) {
  test(`public profile chrome ${width}px`, async ({page,context}, info) => {
    await page.setViewportSize({width,height:width === 1440 ? 900 : 844});
    await mockReads(page);
    const safe = width === 430 ? 34 : 0;
    if (safe) {
      // Explicit Chromium CSS env emulation, not a physical iPhone test.
      const session = await context.newCDPSession(page);
      await session.send("Emulation.setSafeAreaInsetsOverride", {insets:{top:0,left:0,right:0,bottom:safe}});
    }
    const results: { profile: string; headerBottom: number; ctaGap: number|null }[] = [];
    for (const kind of ["artist","venue"] as const) {
      const data = kind === "artist" ? artist : venue;
      await page.goto(`/${kind}s/${data.id}`);
      await expect(page.getByRole("heading", {name:data.name,exact:true})).toBeVisible();
      await page.screenshot({path:info.outputPath(`${kind}-start.png`),animations:"disabled"});
      if (width < 768) {
        const {nav,g} = await navGeometry(page,"Каталог");
        expect(g.pad).toBe(safe);
        await nav.screenshot({path:info.outputPath(`${kind}-nav.png`)});
      }
      await page.evaluate(() => window.scrollTo({top:350,behavior:"instant"}));
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(100);
      const header = await page.locator("header.top").evaluate(el=>({bottom:el.getBoundingClientRect().bottom, color:getComputedStyle(el).backgroundColor,blur:getComputedStyle(el).backdropFilter}));
      const cta = width < 768 ? await page.locator(".public-profile-reference .sticky-cta").evaluate(el=>{
        const target = el.querySelector("a,button")!, rect = target.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
        return {bottom:el.getBoundingClientRect().bottom,navTop:document.querySelector(".bottom-nav")!.getBoundingClientRect().top,hit:target.contains(hit)};
      }) : null;
      results.push({profile:kind,headerBottom:header.bottom,ctaGap:cta?cta.navTop-cta.bottom:null});
      expect(header.color).toBe("rgba(0, 0, 0, 0)");
      expect(header.blur).toBe("none");
      await page.screenshot({path:info.outputPath(`${kind}-scroll.png`),animations:"disabled"});
      await page.locator(".profile-booking-panel").scrollIntoViewIfNeeded();
      await page.screenshot({path:info.outputPath(`${kind}-booking.png`),animations:"disabled"});
      if (width < 768) {
        expect.soft(cta?.hit,`${kind} booking CTA hit target`).toBe(true);
        await page.evaluate(() => window.scrollTo({top:document.documentElement.scrollHeight,behavior:"instant"}));
        const footerGap = await page.evaluate(() => document.querySelector(".bottom-nav")!.getBoundingClientRect().top-document.querySelector("footer.site-footer")!.getBoundingClientRect().bottom);
        expect(footerGap).toBeGreaterThanOrEqual(0);
        const {nav,active} = await navGeometry(page,"Каталог");
        await active.focus();
        await page.keyboard.press("Tab");
        await expect(nav.getByRole("link",{name:"Сделки",exact:true})).toBeFocused();
      }
    }
    if (width < 768) {
      for (const [route,label] of [["/search?kind=artist","Каталог"],["/cabinet/customer","Сделки"],["/profile","Профиль"]]) {
        await page.goto(route);
        const {nav,g} = await navGeometry(page,label);
        expect(g.pad).toBe(safe);
        await nav.screenshot({path:info.outputPath(`${label}-nav.png`)});
      }
    }
    console.log(JSON.stringify({width,safe,results}));
    for (const result of results) {
      expect.soft(result.headerBottom,`${result.profile} header scrolls off`).toBeLessThanOrEqual(0);
      if(result.ctaGap !== null) expect.soft(result.ctaGap, `${result.profile} booking CTA clear of nav`).toBeGreaterThanOrEqual(0);
    }
  });
}
