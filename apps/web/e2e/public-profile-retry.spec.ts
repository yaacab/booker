import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

for (const kind of ["artists", "venues"] as const) {
  test(`${kind} public profile distinguishes unavailable reads from genuine 404 and retries`, async ({ browser, request, baseURL }, info) => {
    test.setTimeout(60_000);
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
    expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
    const catalogResponse = await request.get(`${API_BASE}/catalog/search?city=Москва`);
    expect(catalogResponse.status()).toBe(200);
    const catalog = await catalogResponse.json() as { items: { id: string; name: string }[]; venues: { id: string; name: string }[] };
    const profile = (kind === "artists" ? catalog.items : catalog.venues).find(item => item.name === (kind === "artists" ? "DJ Nova" : "Клуб Сигнал"))!;
    expect(profile).toBeTruthy();
    const profilePath = `/${kind}/${profile.id}`;
    const actualResponse = await request.get(API_BASE + profilePath);
    expect(actualResponse.status()).toBe(200);
    const actual = await actualResponse.json() as { slots: { id: string; starts_at: string; ends_at: string; status: string }[] };
    const future = actual.slots.find(slot => slot.status === "open" && new Date(slot.ends_at).getTime() > Date.now())!;
    expect(future).toBeTruthy();
    const day = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Europe/Moscow" }).format(new Date(future.starts_at));
    const query = new URLSearchParams({ date: day, city: "Москва", slot: future.id }).toString();
    const pagePath = profilePath + "?" + query;
    const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
    try {
      let mode: "503" | "network" | "403" | "ok" = "503";
      let reads = 0, writes = 0;
      let gate: Promise<void> | undefined, release: (() => void) | undefined;
      const headers: { authorization?: string; "x-booker-org"?: string }[] = [];
      await context.route(url => url.protocol === "http:" || url.protocol === "https:", async route => {
        const url = new URL(route.request().url());
        if (url.origin === new URL(API_BASE).origin) {
          if (!["GET", "OPTIONS"].includes(route.request().method()) && url.pathname !== "/analytics/events") { writes++; return route.abort(); }
          if (url.pathname === profilePath && route.request().method() === "GET") {
            reads++; headers.push(route.request().headers());
            if (mode === "network") return route.abort("failed");
            if (mode === "503" || mode === "403") return route.fulfill({ status: Number(mode), json: { detail: "Synthetic failure" }, headers: { "Access-Control-Allow-Origin": new URL(baseURL!).origin } });
            if (gate) await gate;
          }
          return route.continue();
        }
        return url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const pageErrors: string[] = [];
      page.on("pageerror", error => pageErrors.push(error.message));
      const main = page.locator("main.public-profile-reference");
      const retry = main.getByRole("button", { name: "Повторить загрузку профиля" });
      for (const failure of ["503", "network"] as const) {
        mode = failure;
        const before = reads;
        await page.goto(pagePath);
        await expect.poll(() => reads).toBeGreaterThan(before);
        // The old UI incorrectly said 'not found' for 503 and exposed raw fetch failure for network.
        await expect.soft(main.getByRole("alert")).toContainText("Временно не удалось загрузить профиль", { timeout: 3000 });
        expect.soft(await main.getByText(kind === "artists" ? "Не найден" : "Не найдена", { exact: true }).count()).toBe(0);
        expect.soft(await retry.count()).toBe(1);
        await expect(main.locator(".profile-primary-action")).toHaveCount(0);
        await page.screenshot({ path: info.outputPath(`${failure}-error.png`) });
        if (!(await retry.count())) continue;
        mode = "ok"; gate = new Promise<void>(resolve => { release = resolve; });
        const requested = page.waitForRequest(req => new URL(req.url()).pathname === profilePath && req.method() === "GET");
        await retry.click(); await requested;
        await expect(main.getByRole("status", { name: "Загрузка профиля" })).toBeVisible();
        await expect(main.locator(".profile-primary-action")).toHaveCount(0);
        release!(); gate = undefined;
        await expect(main.getByRole("heading", { name: new RegExp(profile.name) })).toBeVisible({ timeout: 10000 });
        await expect(main.locator(".profile-primary-action").first()).toBeVisible();
        await expect(main.locator(".slot-day-hit")).toBeVisible();
        if (kind === "artists") await expect(main.locator(".slot-btn[aria-pressed='true']")).toHaveCount(1);
        const back = new URL(await main.locator(".profile-back").getAttribute("href") || "", baseURL);
        expect(back.searchParams.get("date")).toBe(day);
        expect(back.searchParams.get("city")).toBe("Москва");
        expect(back.searchParams.has("slot")).toBe(false);
        expect(new URL(page.url()).searchParams.get("slot")).toBe(future.id);
        expect(reads - before).toBe(2);
        await page.screenshot({ path: info.outputPath(`${failure}-recovered.png`) });
      }
      mode = "403";
      await page.goto(pagePath);
      await expect.soft(main.getByRole("alert")).toContainText("Профиль недоступен", { timeout: 3000 });
      expect.soft(await main.getByText(kind === "artists" ? "Не найден" : "Не найдена", { exact: true }).count()).toBe(0);
      await expect(retry).toHaveCount(0);
      await expect(main.locator(".profile-primary-action")).toHaveCount(0);

      // This ID is genuinely absent from the isolated catalogue; no mocked success.
      await page.goto(`/${kind}/00000000-0000-4000-8000-000000000000`);
      await expect(main.getByText(kind === "artists" ? "Не найден" : "Не найдена", { exact: true })).toBeVisible();
      await expect(retry).toHaveCount(0);
      await expect(main.locator(".profile-primary-action")).toHaveCount(0);
      expect(headers.every(h => h.authorization === undefined && h["x-booker-org"] === undefined)).toBe(true);
      expect(writes).toBe(0);
      expect(pageErrors).toEqual([]);
      console.log(JSON.stringify({ kind, reads, writes, publicReadHeaders: headers.length, pageErrors }));
    } finally { await context.close(); }
  });
}
