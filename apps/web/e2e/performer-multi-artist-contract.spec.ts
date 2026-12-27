import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

test("same-workspace artist selector scopes package and consent writes to the selected artist", async ({ browser, baseURL }, info) => {
  test.setTimeout(60_000);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  const org = { id: "synthetic-multi-artist-org", name: "Демо", kind: "artist", role: "owner" };
  const a = "profile-a", b = "profile-b", ta = "tariff-a", tb = "tariff-b";
  const targets = [{ resource_type: "artist", resource_id: a, label: "Артист A" }, { resource_type: "artist", resource_id: b, label: "Артист B" }];
  const rows = {
    [a]: { id: ta, title: "Тариф A", honorarium_rub: 30000, public_package: { version: 1, artist: { sets: 1 } } },
    [b]: { id: tb, title: "Тариф B", honorarium_rub: 40000, public_package: { version: 1, artist: { sets: 7 } } },
  };
  const originalA = JSON.stringify(rows[a]);
  const key = `booker.performer.selectedArtist.${org.id}`;
  const digest = (n: number) => n.toString(16).padStart(64, "0");
  const revision = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  let bRevision = 10, bConsent = false, failB = false, delayB = false;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  const writes: { method: string; path: string; body: unknown }[] = [];
  const profileReads: string[] = [], previewReads: string[] = [], errors: string[] = [];
  const path = `/artists/${b}/tariffs/${tb}`;
  const consentPath = `${path}/package-disclosure`;
  const context = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: "reduce", serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  try {
    await context.addInitScript(id => {
      localStorage.setItem("booker.token", "synthetic-session-only");
      localStorage.setItem("booker.org", id);
    }, org.id);
    await context.route(u => u.protocol === "http:" || u.protocol === "https:", async route => {
      const req = route.request(), u = new URL(req.url());
      if (u.origin === new URL(baseURL!).origin) return route.continue();
      if (u.origin !== new URL(API_BASE).origin) return route.abort();
      const headers = { "access-control-allow-origin": new URL(baseURL!).origin, "access-control-allow-headers": "content-type,authorization,x-booker-org", "access-control-allow-methods": "GET,POST,PATCH,PUT,OPTIONS" };
      const reply = (json: unknown, status = 200) => route.fulfill({ status, headers, json });
      if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      if (req.method() !== "GET") {
        if (u.pathname === "/analytics/events") return reply({});
        writes.push({ method: req.method(), path: u.pathname, body: req.postDataJSON() });
        if (org.role !== "owner") return reply({ detail: "denied" }, 403);
        if (u.pathname === path && req.method() === "PATCH") {
          rows[b].public_package = req.postDataJSON().public_package;
          bRevision++; bConsent = false;
          return reply({ id: tb });
        }
        if (u.pathname === consentPath && req.method() === "PUT") {
          const body = req.postDataJSON();
          if (body.enabled && (body.expected_preview_digest !== digest(bRevision) || body.expected_revision !== revision(bRevision))) return reply({ detail: "stale" }, 409);
          bConsent = body.enabled; bRevision++;
          return reply({ enabled: bConsent });
        }
        return reply({ detail: "wrong scope" }, 403);
      }
      if (u.pathname === "/me") return reply({ email: "synthetic@booker.test", organizations: [org], active_organization_id: org.id });
      if (u.pathname.endsWith("/calendar-targets")) return reply({ items: targets });
      if (u.pathname.endsWith("/supply-completeness")) return reply({ score: 80, publication_enabled: false, missing: [] });
      if (u.pathname === consentPath) {
        previewReads.push(u.pathname);
        if (org.role !== "owner") return reply({ detail: "denied" }, 403);
        return reply({ enabled: bConsent, preview: rows[b], preview_digest: digest(bRevision), revision: revision(bRevision) });
      }
      const entry = targets.find(target => u.pathname === `/artists/${target.resource_id}`);
      if (entry) {
        const id = entry.resource_id; profileReads.push(id);
        if (id === b && failB) return reply({ detail: "synthetic temporary failure" }, 503);
        if (id === b && delayB) await hold;
        const row = rows[id as keyof typeof rows];
        return reply({ id, name: entry.label, category: "dj", city: "Москва", verified: true, publication_enabled: false, publication_eligible: false, rider: {}, slots: [], tariffs: [org.role === "viewer" ? { id: row.id, title: row.title, honorarium_rub: row.honorarium_rub } : row] });
      }
      return reply({ items: [] });
    });
    const page = await context.newPage();
    page.on("pageerror", e => errors.push(e.message));
    await page.goto("/cabinet/performer/services");
    const widget = page.locator("section.dashboard-widget", { has: page.getByRole("heading", { name: "Витрина и райдер" }) });
    const select = widget.getByTestId("performer-artist-selector").locator("select");
    const summary = widget.getByTestId("performer-portfolio-summary");
    const draft = widget.getByTestId(`performer-tariff-package-${tb}`);
    const consent = widget.getByTestId(`performer-tariff-disclosure-${tb}`);
    await expect(select.locator("option")).toHaveText(["Артист A", "Артист B"]);
    await expect(select).toHaveValue(a);
    await expect(summary).toContainText("Артист A");
    // A failed read retries B, but its late result cannot replace A after selection changes.
    failB = true;
    await select.selectOption(b);
    await expect(widget.getByRole("alert")).toBeVisible();
    await expect(summary).toHaveCount(0);
    failB = false; delayB = true;
    const retryStarted = page.waitForRequest(r => new URL(r.url()).pathname === `/artists/${b}`);
    await widget.getByRole("button", { name: "Повторить загрузку витрины" }).click(); await retryStarted;
    await select.selectOption(a);
    await expect(summary).toContainText("Артист A");
    const late = page.waitForResponse(r => new URL(r.url()).pathname === `/artists/${b}`);
    delayB = false; release(); await (await late).finished();
    // Let the deliberately late response reach the browser before checking stable selection.
    await page.waitForTimeout(350);
    await expect(select).toHaveValue(a);
    await expect(summary).toContainText("Артист A");
    await expect(draft).toHaveCount(0);
    await select.selectOption(b);
    await expect(select).toHaveValue(b);
    await expect(summary).toContainText("Артист B");
    await expect(widget.getByTestId(`performer-tariff-package-${ta}`)).toHaveCount(0);
    await expect(widget.getByTestId(`performer-tariff-disclosure-${ta}`)).toHaveCount(0);
    await expect(widget.getByTestId("performer-public-link")).toHaveCount(0);
    await expect(widget.getByTestId("performer-share-link")).toHaveCount(0);
    await expect(widget.getByText("Публичная карточка пока недоступна заказчикам.", { exact: true })).toBeVisible();
    await draft.locator("summary").click();
    await draft.getByRole("button", { name: "Изменить параметры пакета" }).click();
    await expect(draft.getByLabel("Количество сетов")).toHaveValue("7");
    await draft.getByLabel("Количество сетов").fill("8");
    await draft.getByRole("button", { name: "Сохранить параметры" }).click();
    await expect(draft.getByRole("button", { name: "Изменить параметры пакета" })).toBeEnabled();
    expect(writes).toEqual([{ method: "PATCH", path, body: { public_package: { version: 1, artist: { sets: 8 } } } }]);
    expect(previewReads).toEqual([]);
    await consent.locator("summary").click();
    await expect(consent.getByRole("heading", { name: "Тариф B" })).toBeVisible();
    const checkbox = consent.getByRole("checkbox");
    const enable = consent.getByRole("button", { name: "Подтвердить согласие на будущий показ" });
    await expect(checkbox).not.toBeChecked(); await expect(enable).toBeDisabled();
    await checkbox.check(); await enable.click();
    await expect(consent.getByText("Согласие на будущий показ сохранено.", { exact: true })).toBeVisible();
    expect(writes).toEqual([
      { method: "PATCH", path, body: { public_package: { version: 1, artist: { sets: 8 } } } },
      { method: "PUT", path: consentPath, body: { enabled: true, expected_preview_digest: digest(11), expected_revision: revision(11) } },
    ]);
    expect(previewReads).toEqual([consentPath, consentPath]);
    expect(JSON.stringify(rows[a])).toBe(originalA);
    await consent.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("selected-b-consent.png") });
    org.role = "viewer";
    await page.reload();
    await expect(select).toHaveValue(b);
    await expect(summary).toContainText("Артист B");
    await expect(draft).toHaveCount(0);
    await expect(consent).toHaveCount(0);
    await select.selectOption(a);
    await expect(summary).toContainText("Артист A");
    await expect(widget.getByTestId(`performer-tariff-package-${ta}`)).toHaveCount(0);
    await expect(widget.getByTestId(`performer-tariff-disclosure-${ta}`)).toHaveCount(0);
    await page.evaluate(storageKey => localStorage.setItem(storageKey, "invalid-stored-id"), key);
    await page.reload();
    await expect(select).toHaveValue(a);
    await expect(summary).toContainText("Артист A");
    expect(writes).toHaveLength(2); expect(previewReads).toHaveLength(2); expect(errors).toEqual([]);
    expect(profileReads.slice(0, 5)).toEqual([a, b, b, a, b]);
    expect(profileReads.at(-1)).toBe(a);
    console.log(JSON.stringify({ profileReads, previewReads, writes, errors }));
  } finally { release(); await context.close(); }
});
