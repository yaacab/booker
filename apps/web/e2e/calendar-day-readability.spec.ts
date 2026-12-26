import { expect, test, type Locator } from "@playwright/test";
import { API_BASE, apiHealth, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

function luminance(rgb: string): number {
  const channels = rgb.match(/^rgb\((\d+),\s*(\d+),\s*(\d+)\)$/);
  expect(channels, `Expected an opaque computed color: ${rgb}`).not.toBeNull();
  const [r, g, b] = channels!.slice(1).map((channel) => {
    const value = Number(channel) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

async function readableDay(cell: Locator, expectedBackground: string) {
  const colors = await cell.evaluate((button) => ({
    background: getComputedStyle(button).backgroundColor,
    foreground: getComputedStyle(button.querySelector("strong")!).color,
    outline: getComputedStyle(button).outlineStyle,
    outlineColor: getComputedStyle(button).outlineColor,
  }));
  const a = luminance(colors.background);
  const b = luminance(colors.foreground);
  expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), "Date numeral contrast").toBeGreaterThanOrEqual(4.5);
  expect(colors.background).toBe(expectedBackground);
  return colors;
}

async function weekColors(table: Locator) {
  return table.evaluate((element) => ({
    background: getComputedStyle(element).backgroundColor,
    firstHeader: getComputedStyle(element.querySelector("th")!).color,
    firstCell: getComputedStyle(element.querySelector("td")!).backgroundColor,
  }));
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  for (const kind of ["artist", "venue"] as const) {
    test(`${kind} month calendar numerals remain readable in cream theme at ${width}px`, async ({ page, request }, info) => {
      test.setTimeout(60_000);
      // Use only the existing isolated synthetic seed; no slots or bookings are changed.
      expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
      expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
      const apiOrigin = new URL(API_BASE).origin;
      const webOrigin = new URL(process.env.BOOKER_E2E_WEB_URL!).origin;
      expect(new URL(apiOrigin).hostname).toBe("127.0.0.1");
      expect(new URL(webOrigin).hostname).toBe("127.0.0.1");
      await page.route("**/*", (route) => {
        const url = new URL(route.request().url());
        return [apiOrigin, webOrigin].includes(url.origin) || url.protocol === "data:"
          ? route.continue() : route.abort();
      });
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: "reduce" });
      expect(await apiHealth(request)).toBe(true);
      const { token } = await login(request, kind === "artist" ? DEMO_ACCOUNTS.artist : DEMO_ACCOUNTS.venue);
      const me = await fetchMe(request, token);
      const org = me.organizations.find((item) => item.kind === kind);
      expect(org).toBeDefined();
      await injectSession(page, token, org!.id);
      await page.goto(`/cabinet/${kind === "artist" ? "performer" : "venue"}/calendar`);

      const week = page.locator(".venue-week-table");
      let initialWeek: Awaited<ReturnType<typeof weekColors>> | undefined;
      if (kind === "venue") {
        await expect(week).toBeVisible();
        initialWeek = await weekColors(week);
        await page.getByRole("button", { name: "Месяц", exact: true }).click();
      }
      const month = page.locator(".month-calendar");
      const unknown = month.locator(".month-day.status-unknown:not(.adjacent)[aria-pressed=false]").first();
      await expect(unknown).toBeVisible();
      // Keep the locator stable after aria-pressed changes.
      const dayLabel = await unknown.getAttribute("aria-label");
      expect(dayLabel).toBeTruthy();
      const day = month.getByRole("button", { name: dayLabel!, exact: true });
      await readableDay(day, "rgb(247, 250, 244)");
      await day.click();
      await expect(day).toHaveAttribute("aria-pressed", "true");
      const selected = await readableDay(day, "rgb(241, 251, 215)");
      expect(selected.outline).toBe("solid");
      expect(selected.outlineColor).toBe("rgb(202, 237, 81)");

      // The demo seed contains an open slot within two weeks. It can be this
      // month or next month, depending on the date on the hosted runner.
      const available = month.locator(".month-day.status-open:not(.adjacent)[aria-pressed=false]").first();
      if (!(await available.count())) {
        await month.getByRole("button", { name: "Следующий месяц" }).click();
      }
      await expect(available).toBeVisible();
      await readableDay(available, "rgb(231, 244, 220)");
      const openLabel = await available.getAttribute("aria-label");
      expect(openLabel).toBeTruthy();
      const open = month.getByRole("button", { name: openLabel!, exact: true });
      await open.focus();
      await page.keyboard.press("Enter");
      await expect(open).toHaveAttribute("aria-pressed", "true");
      await readableDay(open, "rgb(241, 251, 215)");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.screenshot({ path: info.outputPath("selected-month.png"), animations: "disabled" });

      if (kind === "venue") {
        await page.getByRole("button", { name: "Неделя", exact: true }).click();
        await expect(week).toBeVisible();
        expect(await weekColors(week)).toEqual(initialWeek);
      }
    });
  }
}
