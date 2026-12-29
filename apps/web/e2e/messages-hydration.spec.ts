import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, getJson, injectSession, login } from "./helpers";

test("messages direct navigation and reload hydrate cleanly for guests and all signed-in roles", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(120_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  for (const [role, account, width] of [
    ["performer", "artist", 1440], ["performer", "artist", 390], ["performer", "artist", 320],
    ["customer", "customer", 1440], ["customer", "customer", 390], ["customer", "customer", 320],
    ["venue", "venue", 1440], ["venue", "venue", 390], ["venue", "venue", 320],
  ] as const) {
    const session = await login(request, DEMO_ACCOUNTS[account]);
    const org = (await fetchMe(request, session.token)).organizations.find(o => o.kind === account)!;
    expect(org).toBeTruthy();
    const expected = await getJson<{ items: { event_title: string; deal_path: string }[] }>(request, "/messages/inbox", session.token, org.id);
    const backHref = `/cabinet/${role}`;
    const path = backHref + "/messages";
    const expectedTitle = role === "performer" ? "Сообщения исполнителя" : role === "venue" ? "Сообщения площадки" : "Сообщения";
    const context = await browser.newContext({ baseURL, viewport: { width, height: width === 390 ? 844 : 900 },
      serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
        const u = new URL(route.request().url());
        return u.origin === new URL(API_BASE).origin || u.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
      });
      // Record actual title mutations from the first parsed document, before client effects.
      await context.addInitScript(() => {
        const titles: string[] = [];
        (window as Window & { messageTitleHistory?: string[] }).messageTitleHistory = titles;
        const record = () => {
          const title = document.title;
          if (title && titles[titles.length - 1] !== title) titles.push(title);
        };
        new MutationObserver(record).observe(document, { subtree: true, childList: true, characterData: true });
        record();
      });
      const page = await context.newPage();
      const expectStableTitle = async (phase: string) => {
        await expect(page).toHaveTitle(expectedTitle);
        const history = await page.evaluate(() => (window as Window & { messageTitleHistory?: string[] }).messageTitleHistory ?? []);
        console.log(JSON.stringify({ role, width, phase, titleHistory: history }));
        expect.soft(history, `${role} ${width} ${phase} title transitions`).toContain(expectedTitle);
        expect.soft(history, `${role} ${width} ${phase} incorrect cabinet title`).not.toContain("Сделки · Букер");
        expect.soft(history.slice(history.indexOf(expectedTitle)), `${role} ${width} ${phase} title must stay stable`).toEqual([expectedTitle]);
      };
      const pageErrors: string[] = [], hydrationErrors: string[] = [], inboxReads: (string | undefined)[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      page.on("console", msg => {
        if (msg.type() === "error" && /hydrat|server rendered HTML|Minified React error #(418|423|425)/i.test(msg.text())) hydrationErrors.push(msg.text());
      });
      page.on("request", req => {
        if (req.method() === "GET" && new URL(req.url()).pathname === "/messages/inbox") inboxReads.push(req.headers()["x-booker-org"]);
      });
      const main = page.locator("main").filter({ has: page.getByRole("heading", { name: "Сообщения", exact: true }) });
      for (const reload of [false, true]) {
        if (reload) await page.reload(); else await page.goto(path);
        await expect(main.getByRole("link", { name: "Войти", exact: true })).toHaveAttribute("href", `/login?next=${encodeURIComponent(backHref)}`);
        await page.waitForTimeout(350);
        await expectStableTitle(`guest reload=${reload}`);
        expect.soft(pageErrors, `${role} ${width} guest reload=${reload}`).toEqual([]);
        expect.soft(hydrationErrors, `${role} ${width} guest reload=${reload}`).toEqual([]);
      }
      expect(inboxReads).toHaveLength(0);
      await injectSession(page, session.token, org.id);
      let releaseRead: (()=>void)|undefined;
      let heldReadStarted = false;
      const heldRead = new Promise<void>(resolve => { releaseRead = resolve; });
      const holdRead=async (route: import("@playwright/test").Route)=>{heldReadStarted=true;await heldRead;await route.continue();};
      await page.route(API_BASE+"/messages/inbox",holdRead);
      await page.goto(path);
      await expect(main.getByRole("status").filter({hasText:"Загрузка"})).toBeVisible();
      await expect(main.getByRole("heading",{name:"Пока тихо"})).toHaveCount(0);
      await page.screenshot({path:info.outputPath(`${role}-${width}-loading.png`)});
      await expect.poll(()=>heldReadStarted).toBe(true); releaseRead!();
      await expect(main.getByRole("status").filter({hasText:"Загрузка"})).toHaveCount(0);
      for (const reload of [false, true]) {
        pageErrors.length = 0; hydrationErrors.length = 0;
        const loaded = page.waitForResponse(response => response.request().method() === "GET" && new URL(response.url()).pathname === "/messages/inbox" && response.status() === 200);
        if (reload) await page.reload(); else await page.goto(path + "?direct=1");
        await loaded;
        await expect(main.getByRole("link", { name: "К кабинету" })).toHaveAttribute("href", backHref);
        await expect(main.locator(".inbox-row")).toHaveCount(expected.items.length);
        if (!expected.items.length) await expect(main.getByRole("heading", { name: "Пока тихо" })).toBeVisible();
        else for (const [i, item] of expected.items.entries()) {
          await expect(main.locator(".inbox-row").nth(i).getByRole("heading")).toHaveText(item.event_title || "Сделка");
          await expect(main.locator(".inbox-row").nth(i).getByRole("link", { name: "Открыть переписку" })).toHaveAttribute("href", item.deal_path);
        }
        if (!reload) { expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width); await page.screenshot({path:info.outputPath(`${role}-${width}-actual-inbox.png`)}); }
        await page.waitForTimeout(350);
        const messages = { role, width, reload, items: expected.items.length, pageErrors, hydrationErrors, inboxReads: inboxReads.length };
        console.log(JSON.stringify(messages));
        await expectStableTitle(`authenticated reload=${reload}`);
        expect.soft(pageErrors, `${role} ${width} authenticated reload=${reload}`).toEqual([]);
        expect.soft(hydrationErrors, `${role} ${width} authenticated reload=${reload}`).toEqual([]);
      }
      expect(inboxReads.length).toBeGreaterThanOrEqual(2);
      expect(new Set(inboxReads)).toEqual(new Set([org.id]));
      // Client session removal followed by a direct reload still returns the existing guest path.
      await page.evaluate(() => { localStorage.removeItem("booker.token"); localStorage.removeItem("booker.org"); });
      pageErrors.length = 0; hydrationErrors.length = 0;
      const lastReadCount = inboxReads.length;
      await page.reload();
      await expect(main.getByRole("link", { name: "Войти", exact: true })).toHaveAttribute("href", `/login?next=${encodeURIComponent(backHref)}`);
      await page.waitForTimeout(350);
      await expectStableTitle("signed-out reload");
      expect(inboxReads.length).toBe(lastReadCount);
      expect.soft(pageErrors).toEqual([]);
      expect.soft(hydrationErrors).toEqual([]);
    } finally { await context.close(); }
  }
});
