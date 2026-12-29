import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

// Run with BOOKER_INTERNAL_API_URL set only for Next to the unused loopback
// origin BOOKER_E2E_METADATA_ORIGIN. Browser reads use the healthy seeded API.
for (const timing of ["immediate", "held", "stalled"] as const) {
  test(`client recovery restores public profile title after ${timing} server metadata failure`, async ({ browser, request, baseURL }, info) => {
    test.setTimeout(60_000);
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    const upstream = new URL(process.env.BOOKER_E2E_METADATA_ORIGIN!);
    expect(upstream.hostname).toBe("127.0.0.1");
    expect(upstream.protocol).toBe("http:");
    expect(Number(upstream.port)).toBeGreaterThan(1023);
    expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
    expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
    expect(new Set([upstream.origin, new URL(API_BASE).origin, new URL(baseURL!).origin]).size).toBe(3);
    const catalogResponse = await request.get(`${API_BASE}/catalog/search?city=Москва`);
    expect(catalogResponse.status()).toBe(200);
    const catalog = await catalogResponse.json() as {
      items: { id: string; name: string }[];
      venues: { id: string; name: string }[];
    };
    const profiles = [
      { path: `/artists/${catalog.items.find(item => item.name === "DJ Nova")?.id}`, name: "DJ Nova", title: "DJ Nova · Букер" },
      { path: `/venues/${catalog.venues.find(item => item.name === "Клуб Сигнал")?.id}`, name: "Клуб Сигнал", title: "Клуб Сигнал — площадка · Букер" },
    ];
    expect(profiles.every(profile => !profile.path.endsWith("undefined"))).toBe(true);

    for (const profile of profiles) {
      const context = await browser.newContext({
        baseURL,
        viewport: { width: 390, height: 844 },
        serviceWorkers: "block",
        proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" },
      });
      let metadataReads = 0;
      let pending: ServerResponse | undefined;
      const fail = (res: ServerResponse) => {
        res.writeHead(503, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ detail: "Synthetic metadata failure" }));
      };
      const server = createServer((req, res) => {
        if (req.method !== "GET" || req.url !== profile.path) {
          res.writeHead(404).end();
          return;
        }
        metadataReads++;
        if (timing !== "immediate" && !pending) pending = res;
        else fail(res);
      });
      let allowClientRead: () => void;
      const clientGate = new Promise<void>(resolve => { allowClientRead = resolve; });
      try {
        server.listen(Number(upstream.port), upstream.hostname);
        await once(server, "listening");
        let profileReads = 0;
        const page = await context.newPage();
        const pageErrors: string[] = [];
        page.on("pageerror", error => pageErrors.push(error.message));
        await page.route(`${API_BASE}${profile.path}`, async route => {
          profileReads += 1;
          if (timing === "immediate") await clientGate;
          return route.continue();
        });

        await page.goto(profile.path, { waitUntil: "commit" });
        if (timing !== "immediate") {
          await expect.poll(() => metadataReads, { timeout: 15_000 }).toBe(1);
          // Release on the route loading boundary, independently of the browser API.
          await expect(page.getByRole("main", { name: "Загружаем страницу" })).toBeVisible();
          expect(profileReads).toBe(0);
          if (timing === "held") fail(pending!);
        }
        await page.waitForLoadState("load");
        expect(metadataReads).toBe(1);
        const main = page.locator("main.public-profile-reference");
        if (timing === "immediate") {
          await expect(main.getByRole("status", { name: "Загрузка профиля" })).toBeVisible();
          await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-metadata-failed-loading.png`) });
          allowClientRead!();
        }
        if (timing === "stalled") {
          // A transport timeout follows the existing catch path, unlike an HTTP error.
          expect(pending!.destroyed).toBe(true);
        } else {
          await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
        }

        await expect(main.getByRole("heading", { name: new RegExp(profile.name) })).toBeVisible();
        await expect(page).toHaveTitle(profile.title);
        await expect(page.locator("title")).toHaveCount(1);
        expect(profileReads).toBeGreaterThanOrEqual(1);
        expect(pageErrors).toEqual([]);
        await page.screenshot({ path: info.outputPath(`${profile.path.split("/")[1]}-metadata-failed-recovered.png`) });
      } finally {
        allowClientRead!();
        server.closeAllConnections();
        server.close();
        await context.close();
      }
    }
  });
}
