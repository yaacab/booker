import { expect, test, type Page } from "@playwright/test";

type Kind = "artist" | "venue";

// Match the isolated local geometry harness; animation timing must not shift scroll coordinates.
test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function openComparison(page: Page, kind: Kind, count: number, unavailable = false, details = false) {
  const columns = Array.from({ length: count }, (_, i) => ({
    id: `sample-${i}`,
    name: `${kind === "artist" ? "Артист" : "Площадка"} №${i + 1}`,
    city: ["Москва", "Казань", "Тула", "Самара"][i],
    category: kind === "artist" ? "dj" : "venue",
    verified: i % 2 === 0,
    capacity: 100 + i * 10,
    honorarium_hint: i === 0 ? null : `от ${i}0 000 ₽`,
  }));
  const ids = columns.map(column => column.id).join(",");
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname)) return route.abort();
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type,authorization,x-booker-org" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    if (request.method() !== "GET") return route.abort();
    if (!url.pathname.startsWith("/api/") && url.origin !== process.env.BOOKER_API_URL) return route.continue();
    const path = url.pathname.replace(/^\/api\//, "/");
    if (path === "/compare" && url.searchParams.get("target_type") === kind && url.searchParams.get("ids") === ids) {
      if (unavailable) return route.fulfill({ status: 503, headers, json: { detail: "Временно недоступно" } });
      const fields = ["name", "city", "category", "verified", "capacity", "honorarium_hint"];
      if (!details) return route.fulfill({ headers, json: { fields, columns } });
      const facts = columns.map((column, i) => ({
        ...column,
        formats: i ? [] : ["джаз", "длинныйформат".repeat(7), { secret: "hidden" }],
        travel_ok: [false, null, true, "invalid"][i],
        district: i ? " " : "Хамовники", metro: i ? null : "Спортивная", hall_count: i + 1,
        review_count: [9, 10, 0, 1][i], show_rating: i < 2, average_rating: 4.8,
        rider_json: "hidden",
      }));
      return route.fulfill({ headers, json: {
        fields: [...fields, "rider_json"], columns: facts,
        detail_fields: ["formats", "travel_ok", "district", "metro", "hall_count", "review_count", "review_count", "rider_json"],
      } });
    }
    if (columns.some(column => path === `/${kind}s/${column.id}`)) {
      return route.fulfill({ headers, json: { media_url: null } });
    }
    return route.abort();
  });
  await page.goto(`/compare?type=${kind}&ids=${unavailable ? columns[0].id : ids}`);
  return columns;
}

for (const [width, height] of [[320, 720], [390, 844], [430, 932], [1440, 900]]) {
  test(`vertical scroll at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await openComparison(page, "venue", 4);
    const profile = page.locator(".compare-profile-name").first();
    await expect(profile).toBeVisible();
    const header = page.locator("header.top");
    const nav = page.locator(".bottom-nav");
    const navBefore = await nav.boundingBox();
    const heading = page.locator(".compare-heading h1");
    const top = await heading.evaluate(el => el.getBoundingClientRect().top);
    await page.evaluate(distance => window.scrollTo({ top: distance, behavior: "instant" }), top - 12);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
    const bottom = await header.evaluate(el => el.getBoundingClientRect().bottom);
    const hit = await heading.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(rect.left + 20, rect.top + 20));
    });
    console.log({ width, bottom, hit, heading: await heading.boundingBox(), navBefore });
    await page.screenshot({ path: info.outputPath("scroll.png"), animations: "disabled" });
    if (width < 768) {
      expect.soft(bottom).toBeLessThanOrEqual(0);
      expect.soft(hit).toBe(true);
      expect(await nav.boundingBox()).toEqual(navBefore);
      await expect(header).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    } else {
      expect(bottom).toBeGreaterThan(0);
    }
    await profile.focus();
    await expect(profile).toBeFocused();
    await profile.click({ trial: true });
    await page.locator(".compare-table tfoot a").first().click({ trial: true });
  });
}

for (const [width, height] of [[320, 720], [390, 844], [430, 932]]) {
  for (const kind of ["artist", "venue"] as const) {
    test(`mobile cream comparison ${kind} at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height });
      await openComparison(page, kind, 4);
      const table = page.locator(".compare-table");
      await expect(table).toBeVisible();
      const region = page.locator(".compare-table-scroll");
      await region.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
      if (process.env.PUB06_DIR) {
        await page.screenshot({ path: info.outputPath("first.png") });
        await region.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        await page.screenshot({ path: info.outputPath("last.png") });
      }
      const label = table.locator("tbody th").first();
      if (kind === "venue") {
        const capacity = table.getByRole("rowheader", { name: "Вместимость" });
        expect(await capacity.evaluate(el => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        })).toBe(1);
      }
      await expect(label).toHaveCSS("background-color", "rgb(246, 237, 225)");
      await expect(label).toHaveCSS("font-weight", "700");
      await expect(label).toHaveCSS("box-shadow", /rgb\(193, 149, 83\)/);
      const cells = table.locator("tbody tr > td:first-of-type");
      await expect(cells.first()).toHaveCSS("background-color", "rgb(250, 242, 231)");
      await expect(cells.nth(1)).toHaveCSS("background-color", "rgb(255, 250, 243)");
      const contrasts = await page.locator(".compare-scroll-hint, .compare-table :is(th, td, .compare-profile-name, .compare-profile-category, .btn, .compare-verified > span, .profile-media-empty > span:last-child)").evaluateAll(elements => {
        function luminance(color: string) {
          const channels = color.match(/\d+/g)!.map(Number).map(value => value / 255);
          const linear = channels.map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
          return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
        }
        return elements.map(el => {
          let surface = el;
          while (surface.parentElement && getComputedStyle(surface).backgroundColor === "rgba(0, 0, 0, 0)") surface = surface.parentElement;
          const ink = luminance(getComputedStyle(el).color);
          const background = getComputedStyle(surface);
          const gradient = el.closest(".profile-media-empty");
          const stops = gradient && getComputedStyle(gradient).backgroundImage.match(/rgb\([^)]+\)/g);
          const paper = stops ? Math.min(...stops.map(luminance)) : luminance(background.backgroundColor);
          return (Math.max(ink, paper) + 0.05) / (Math.min(ink, paper) + 0.05);
        });
      });
      expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5);
      expect(await table.locator("th, td").evaluateAll(cells => cells.filter(cell => cell.scrollWidth > cell.clientWidth + 1).map(cell => cell.textContent))).toEqual([]);
    });
  }
}

for (const width of [320, 390, 430, 1440]) {
  for (const kind of ["artist", "venue"] as const) {
    for (const count of [2, 3, 4]) {
      test(`${kind} × ${count} at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 1440 ? 980 : 1180 });
        const columns = await openComparison(page, kind, count);
        const region = page.getByRole("region", { name: "Таблица сравнения кандидатов" });
        await expect(region).toBeVisible();
        const labels = region.locator("tr > th:first-child");
        const hint = page.locator(".compare-scroll-hint");
        const positions = () => labels.evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect().left));
        const first = await positions();
        const capture = async (state: string) => {
          if (process.env.PUB06_DIR && count === 4) {
            await page.screenshot({ path: `${process.env.PUB06_DIR}/${kind}-${width}-${state}.png` });
          }
        };
        await capture("first");
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if (width === 1440) {
          await expect(hint).toBeHidden();
          await expect(labels.first()).toHaveCSS("position", "static");
          await expect(labels.first()).toHaveCSS("width", "125px");
        } else {
          expect(await region.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
          const checkColumn = async (index: number) => {
            const bounds = await region.evaluate((el, column) => {
              const table = el.querySelector("table")!;
              const row = table.rows[0];
              return {
                left: row.cells[0].getBoundingClientRect().right,
                right: el.getBoundingClientRect().right,
                cells: Array.from(table.rows, tr => tr.cells[column].getBoundingClientRect()),
              };
            }, index);
            for (const cell of bounds.cells) {
              expect(cell.left).toBeGreaterThanOrEqual(bounds.left - 1);
              expect(cell.right).toBeLessThanOrEqual(bounds.right + 1);
            }
          };
          await checkColumn(1);
          await region.focus();
          await page.keyboard.press("ArrowRight");
          await expect.poll(() => region.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
          await region.evaluate(el => { el.scrollLeft = el.scrollWidth; });
          await expect.poll(() => region.evaluate(el => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThan(1);
          await capture("last");
          expect(await positions()).toEqual(first);
          await checkColumn(count);
          await expect(hint).toBeVisible();
          await expect(region).toHaveAccessibleDescription(/Прокрутите таблицу/);
          const edges = await labels.evaluateAll(cells => cells.map(cell => cell.getBoundingClientRect()));
          for (const [index, box] of edges.entries()) {
            if (index) expect(box.top).toBeCloseTo(edges[index - 1].bottom, 1);
          }
          for (const label of await labels.all()) {
            await expect(label).toHaveCSS("position", "sticky");
            await expect(label).toHaveCSS("background-color", /^rgb\(/);
            await expect(label).toHaveCSS("opacity", "1");
            const box = await label.boundingBox();
            expect(box!.x).toBeCloseTo((await region.boundingBox())!.x, 0);
          }
        }
        await expect(region.locator(".compare-profile-name")).toHaveText(columns.map(column => column.name));
        await expect(region.locator("tbody tr").first().locator("td")).toHaveText(columns.map(column => column.city));
        await expect(region.locator("tbody tr").nth(1).locator("td")).toHaveText(columns.map(() => kind === "artist" ? "DJ" : "Площадка"));
        await expect(region.locator("tbody tr").nth(2).locator("td")).toHaveText(columns.map(column => column.verified ? /✓Подтверждён/ : "Не подтверждён"));
        if (kind === "venue") {
          await expect(region.locator("tbody tr").nth(3).locator("td")).toHaveText(columns.map(column => `До ${column.capacity} гостей`));
        } else {
          await expect(region.getByText("Вместимость")).toHaveCount(0);
        }
        await expect(region.locator(".compare-price-cell")).toHaveText(columns.map(column => column.honorarium_hint ?? "Нет данных"));
        const last = region.locator("thead th").last();
        const favorite = last.getByRole("button", { name: "Добавить в избранное" });
        await region.focus();
        for (let i = 0; i < count; i++) {
          await page.keyboard.press("Tab");
          await expect(region.getByRole("link", { name: /Открыть профиль:/ }).nth(i)).toBeFocused();
          if (i < count - 1) {
            await page.keyboard.press("Tab");
            await page.keyboard.press("Tab");
          }
        }
        await page.keyboard.press("Tab");
        await expect(favorite).toBeFocused();
        await favorite.click({ trial: true });
        if (width !== 1440) {
          const label = await labels.first().boundingBox();
          expect((await favorite.boundingBox())!.x).toBeGreaterThanOrEqual(label!.x + label!.width);
        }
        await page.keyboard.press("Tab");
        await expect(last.locator(".compare-profile-name")).toBeFocused();
        const profile = region.locator("tfoot a").last();
        await expect(profile).toHaveAttribute("href", `/${kind}s/${columns[count - 1].id}`);
        await profile.click({ trial: true });
      });
    }
  }
}

for (const width of [320, 390, 1440]) {
  for (const kind of ["artist", "venue"] as const) {
    for (const count of [2, 4]) {
      test(`public comparison facts ${kind} × ${count} at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: width === 320 ? 720 : 844 });
        await openComparison(page, kind, count, false, true);
        const table = page.getByRole("table");
        const row = (name: string) => table.getByRole("row").filter({ has: page.getByRole("rowheader", { name, exact: true }) });
        await expect(row("Отзывы").locator("td")).toHaveText([
          "9 отзывов · оценка после 10", "10 отзывов · 4,8/5", "0 отзывов", "1 отзыв · оценка после 10",
        ].slice(0, count));
        await expect(table).not.toContainText(/hidden|Дополнительно|\[object Object\]/);
        if (kind === "artist") {
          await expect(row("Форматы").locator("td").first()).toHaveText("джаз, " + "длинныйформат".repeat(7));
          await expect(row("Форматы").locator("td").nth(1)).toHaveText("Не указано");
          await expect(row("Выезд").locator("td")).toHaveText(["Нет", "Не указано", "Да", "Не указано"].slice(0, count));
          await expect(row("Залы")).toHaveCount(0);
        } else {
          await expect(row("Форматы")).toHaveCount(0);
          await expect(row("Район").locator("td").first()).toHaveText("Хамовники");
          await expect(row("Метро").locator("td").first()).toHaveText("Спортивная");
          await expect(row("Район").locator("td").nth(1)).toHaveText("Не указано");
          await expect(row("Метро").locator("td").nth(1)).toHaveText("Не указано");
          await expect(row("Залы").locator("td")).toHaveText(["1", "2", "3", "4"].slice(0, count));
        }
        const region = page.locator(".compare-table-scroll");
        const label = row("Отзывы").locator("th");
        const start = await label.boundingBox();
        await region.evaluate(el => { el.scrollLeft = el.scrollWidth; });
        expect((await label.boundingBox())!.x).toBeCloseTo(start!.x, 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        expect(await table.locator("tbody td").evaluateAll(cells => cells.every(cell => cell.scrollWidth <= cell.clientWidth + 1))).toBe(true);
        await table.locator("tfoot a").last().click({ trial: true });
      });
    }
  }
}

test("comparison restores public rows once after a 503", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openComparison(page, "artist", 2, false, true);
  await expect(page.getByRole("rowheader", { name: "Отзывы" })).toHaveCount(1);
  let attempts = 0;
  await page.route(url => url.pathname === "/compare" && url.searchParams.has("target_type"), async route => {
    if (route.request().method() !== "GET") return route.fallback();
    attempts++;
    if (attempts === 1) {
      return route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, json: { detail: "retry" } });
    }
    return route.fallback();
  });
  await page.reload();
  await page.getByRole("button", { name: "Повторить загрузку сравнения" }).click();
  await expect(page.getByRole("rowheader", { name: "Отзывы" })).toHaveCount(1);
  await expect(page.locator(".compare-price-cell").last()).toHaveText("от 10 000 ₽");
  expect(attempts).toBe(2);
});

test("legacy comparison omits detail rows", async ({ page }) => {
  await openComparison(page, "artist", 2);
  await expect(page.locator(".compare-table tbody tr")).toHaveCount(4);
  await expect(page.locator(".compare-table")).not.toContainText(/Отзывы|Выезд|Форматы/);
});

test("no scroll hint for invalid selection or unavailable comparison", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await openComparison(page, "artist", 2, true);
  await expect(page.getByRole("heading", { name: "Кого сравним?" })).toBeVisible();
  await expect(page.locator(".compare-scroll-hint")).toHaveCount(0);
  await page.goto("/compare?type=artist&ids=sample-0,sample-1");
  await expect(page.getByRole("button", { name: "Повторить загрузку сравнения" })).toBeVisible();
  await expect(page.locator(".compare-scroll-hint")).toHaveCount(0);
});
