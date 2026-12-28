import { expect, test } from "@playwright/test";
import { API_BASE, getJson, injectSession, postJson, seedNegotiation } from "./helpers";

test("own Control Room shows stored facts and the latest offer without a false empty state", async ({ browser, request, baseURL }, info) => {
  test.setTimeout(90_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(new URL(API_BASE).hostname).toBe("127.0.0.1");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(new URL(baseURL!).hostname).toBe("127.0.0.1");
  const ctx = await seedNegotiation(request, { honorariumRub: 100000 });
  const orgId = ctx.customer.orgId!;
  const notes = "Формат: частный праздник; райдер:звук,свет; пожелания:монтаж; до 18:00\nВход со двора";
  const keyMarker = "b1848205-5144-43a7-8e24-a027454ad27e";
  const created = await postJson<{ id: string; requirements: { id: string; category_code: string }[] }>(request, "/events", ctx.customer.token, {
    organization_id: orgId, title: "Юбилей · Северная терраса", city: "Москва", event_date: ctx.startsAt, guest_count: 80, budget_rub: 200000,
    notes: notes + "; idempotency:" + keyMarker,
    requirements: ["dj", "host", "venue"].map(category_code => ({ category_code, qty: 1 })),
  }, orgId);
  const dj = created.requirements.find(r => r.category_code === "dj")!;
  const chosen = await postJson<{ id: string }>(request, `/events/${created.id}/requests`, ctx.customer.token,
    { resource_type: "artist", resource_id: ctx.artistId, requirement_id: dj.id }, orgId);
  const offer = await postJson<{ id: string; booking_id: string; version: { total_rub: number } }>(request, `/requests/${chosen.id}/offers`, ctx.owner.token,
    { honorarium_rub: 90000, slot_id: ctx.slotId, terms: "DJ-сет 3 часа" }, ctx.owner.orgId);
  expect(offer.version.total_rub).toBeGreaterThan(90000);
  const path = `/events/${created.id}`;
  const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 }, serviceWorkers: "block", proxy: { server: "http://127.0.0.1:9", bypass: "127.0.0.1" } });
  let writes = 0;
  try {
    await context.route(url => url.protocol === "http:" || url.protocol === "https:", route => {
      const url = new URL(route.request().url());
      if (url.origin === new URL(API_BASE).origin && !["GET","OPTIONS"].includes(route.request().method()) && url.pathname !== "/analytics/events") {
        writes++; return route.abort();
      }
      return url.origin === new URL(API_BASE).origin || url.origin === new URL(baseURL!).origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    await injectSession(page, ctx.customer.token, orgId);
    await page.goto(path);
    const facts = page.getByRole("region", { name: "Параметры события" });
    await expect(facts).toBeVisible({ timeout: 15000 });
    const money = (n: number) => new Intl.NumberFormat("ru-RU").format(n).replace(/[\u00a0\u202f]/g, " ") + " ₽";
    const row = (label: string) => facts.locator("div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
    expect.soft(await row("Бюджет (лимит)").innerText()).toBe("до " + money(200000));
    expect.soft(await row("Подтверждённые суммы сделок").innerText()).toBe("пока нет");
    await expect(facts).toContainText("Предложения: 1 · Принятые офферы: 0");
    expect.soft(await facts.innerText()).toContain("райдер:звук,свет; пожелания:монтаж; до 18:00");
    expect.soft(await facts.innerText()).toContain("Вход со двора");
    expect.soft(await facts.innerText()).not.toContain(keyMarker);
    expect.soft(await facts.innerText()).not.toContain("без особых требований");
    expect.soft(await page.locator(".event-team-section .event-role-card").filter({ hasText: "DJ" }).innerText()).toContain("DJ Nova");
    expect.soft(await page.locator(".event-team-section .event-role-card").filter({ hasText: "DJ" }).innerText()).toContain(money(offer.version.total_rub));
    await expect(page.locator(".event-team-section .event-role-card").filter({ hasText: "Ведущий" }).getByRole("link", { name: "Найти на эту дату" })).toBeVisible();
    const readiness = page.locator(".event-readiness");
    const action = page.getByRole("region", {name:"Ближайшее действие"});
    await expect(readiness.getByText("0 / 3",{exact:true})).toBeVisible();
    await expect(action).toContainText("Предложение получено");
    await expect(action.getByRole("link")).toHaveAttribute("href",`/deals/${offer.booking_id}`);
    await page.screenshot({ path: info.outputPath("control-room-current.png"), fullPage: true });

    const latest = await postJson<{ total_rub: number; quote_id: string }>(request, `/offers/${offer.id}/versions`, ctx.owner.token,
      { honorarium_rub: 210000, terms: "Новая смета" }, ctx.owner.orgId);
    const room = await getJson<{ quote: { total_rub: number; quote_id: string } }>(request, `/deal-room/${offer.booking_id}`, ctx.customer.token, orgId);
    expect(room.quote).toMatchObject({ total_rub: latest.total_rub, quote_id: latest.quote_id });
    await page.reload(); await expect(facts).toBeVisible();
    expect.soft(await row("Подтверждённые суммы сделок").innerText()).toBe("пока нет");
    expect.soft(await facts.innerText()).not.toContain("больше вашего лимита");
    expect.soft(await page.locator(".event-team-section").innerText()).toContain(money(latest.total_rub));
    await page.screenshot({ path: info.outputPath("control-room-current-version.png"), fullPage: true });

    // A real competing proposal for the same position is not part of a contractual subtotal.
    const competitor = await postJson<{ id: string }>(request, `/events/${created.id}/requests`, ctx.customer.token,
      { resource_type: "artist", resource_id: ctx.artistId, requirement_id: dj.id }, orgId);
    const second = await postJson<{ booking_id: string; version:{total_rub:number} }>(request, `/requests/${competitor.id}/offers`, ctx.owner.token,
      { honorarium_rub: 150000, slot_id: ctx.slotId }, ctx.owner.orgId);
    await page.reload(); await expect(facts).toBeVisible();
    await expect(facts).toContainText("Предложения: 2 · Принятые офферы: 0");
    await expect(row("Подтверждённые суммы сделок")).toHaveText("пока нет");
    await expect(facts).not.toContainText("больше вашего лимита");
    expect(await page.locator(".event-team-section").innerText()).toContain(money(second.version.total_rub));

    for (const width of [320,390,1440]) {
      await page.setViewportSize({width,height:900});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({path:info.outputPath(`${width}-real-alternatives.png`),fullPage:true});
    }

    // Intentionally inject synthetic response evidence (not a payment or booking mutation).
    const eventURL = `${API_BASE}/events/${created.id}`;
    let fault: "historical"|"unknown"|"currencyUnknown"|"partial" = "historical";
    const mocked = async (route: import("@playwright/test").Route) => {
      const response = await route.fetch();
      const data = await response.json();
      const selected = data.requests.find((r: {id:string}) => r.id === chosen.id);
      selected.booking_status = "Confirmed";
      selected.estimate = {state:fault === "unknown" ? "unknown" : "confirmed",currency:"RUB",
        current_offer_rub:latest.total_rub,accepted_offer_rub:offer.version.total_rub,
        contracted_rub:fault==="unknown" ? null : offer.version.total_rub};
      if (fault === "currencyUnknown") {
        selected.offer_total_rub = 90000; // old API field from a non-comparable USD fixture
        selected.estimate = {state:"unknown",currency:"RUB",current_offer_rub:null,accepted_offer_rub:null,contracted_rub:null};
      }
      if (fault === "partial") delete selected.estimate;
      const position = data.readiness.positions.find((r: {requirement_id:string})=>r.requirement_id===dj.id);
      position.ready=1; position.missing=0; data.readiness.ready_total=1; data.readiness.missing_total=2;
      await route.fulfill({response,json:data});
    };
    await page.route(eventURL,mocked);
    await page.reload(); await expect(facts).toBeVisible();
    await expect(row("Подтверждённые суммы сделок")).toHaveText(money(offer.version.total_rub));
    await expect(page.locator(".event-team-section")).toContainText("Подтверждённая сумма:");
    await expect(page.locator(".event-team-section")).toContainText("Текущий оффер (не подтверждён):");
    await expect(facts).toContainText("Обязательных позиций без подтверждённой суммы: 2");
    await expect(facts).not.toContainText("больше вашего лимита");
    await page.screenshot({path:info.outputPath("1440-mocked-historical-confirmed.png"),fullPage:true});
    fault = "unknown";
    await page.reload(); await expect(facts).toBeVisible();
    await expect(row("Подтверждённые суммы сделок")).toHaveText("пока нет");
    await expect(facts).toContainText("Суммы для уточнения: 1");
    await expect(page.locator(".event-team-section")).toContainText("Сумма не подтверждена");
    fault = "currencyUnknown";
    await page.reload(); await expect(facts).toBeVisible();
    await expect(row("Подтверждённые суммы сделок")).toHaveText("пока нет");
    await expect(page.locator(".event-team-section")).not.toContainText(money(90000));
    await expect(page.locator(".event-team-section")).toContainText("Сумма не подтверждена");
    fault = "partial";
    await page.reload(); await expect(facts).toBeVisible();
    await expect(row("Подтверждённые суммы сделок")).toHaveText("не загружены");
    await expect(page.locator(".event-team-section")).not.toContainText(money(latest.total_rub));
    await page.unroute(eventURL,mocked);
    await postJson(request, `/bookings/${second.booking_id}/cancel`, ctx.customer.token, {}, orgId);

    await postJson(request, `/offers/${offer.id}/ack`,ctx.owner.token,{side:"supplier",quote_id:latest.quote_id},ctx.owner.orgId);
    await postJson(request, `/offers/${offer.id}/ack`,ctx.customer.token,{side:"customer",quote_id:latest.quote_id},orgId);
    await postJson(request, `/bookings/${offer.booking_id}/hold`,ctx.customer.token,{},orgId);
    await page.reload(); await expect(facts).toBeVisible();
    await expect(readiness.getByText("0 / 3",{exact:true})).toBeVisible();
    await expect(action).toContainText("Дата удерживается, но сделка ещё не подтверждена");
    await expect(facts).toContainText("Предложения: 0 · Принятые офферы: 1");
    await expect(page.locator(".event-team-section")).toContainText("Оффер принят");
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:info.outputPath("390-real-hold.png"),fullPage:true});
    await page.setViewportSize({width:1440,height:900});
    await page.screenshot({path:info.outputPath("1440-real-hold.png"),fullPage:true});
    await postJson(request, `/bookings/${offer.booking_id}/cancel`, ctx.customer.token, {}, orgId);
    await page.reload(); await expect(facts).toBeVisible();
    expect.soft(await row("Подтверждённые суммы сделок").innerText()).toBe("пока нет");
    await expect(readiness.getByText("0 / 3",{exact:true})).toBeVisible();
    await expect(action).not.toContainText("Дата удерживается");
    expect.soft(await facts.innerText()).not.toContain("больше вашего лимита");
    expect.soft(await page.locator(".event-team-section").innerText()).not.toContain(money(latest.total_rub));

    const empty = await postJson<{ id: string }>(request, "/events", ctx.customer.token, {
      organization_id: orgId, title: "Без лимита и заметок", event_date: ctx.startsAt, guest_count: 80,
    }, orgId);
    await page.goto(`/events/${empty.id}`); await expect(facts).toBeVisible();
    expect.soft(await row("Бюджет (лимит)").innerText()).toBe("не указан");
    expect.soft(await row("Подтверждённые суммы сделок").innerText()).toBe("пока нет");
    expect.soft(await facts.innerText()).toContain("Заметки");
    expect.soft(await facts.innerText()).toContain("не указаны");
    // Old/partial response explicitly missing fields must not look like genuine empty values.
    await page.route(`${API_BASE}/events/${empty.id}`, async route => {
      const response = await route.fetch();
      const data = await response.json();
      delete data.budget_rub; delete data.notes; delete data.requests;
      await route.fulfill({ response, json: data });
    });
    await page.reload(); await expect(facts).toBeVisible();
    expect.soft(await row("Бюджет (лимит)").innerText()).toBe("не загружен");
    expect.soft(await row("Подтверждённые суммы сделок").innerText()).toBe("не загружены");
    expect.soft(await facts.innerText()).toContain("не загружены");
    expect(writes).toBe(0);
  } finally { await context.close(); }
});
