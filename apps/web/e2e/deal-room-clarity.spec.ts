import { expect, test, type Page } from "@playwright/test";

const booking = "10101010-1010-4010-8010-101010101010";
const eventId = "20202020-2020-4020-8020-202020202020";
const expires = new Date(Date.now() + 3_600_000).toISOString();
const longBody = "Технический текст\n" + "документ".repeat(250);
const fixture = {
  booking_id: booking, offer_id: "offer", event_id: eventId, role: "customer", workspace_kind: "customer",
  event_title: "Демо · Вечер музыки", status: "AwaitingContract", next_step: "Технически подтвердить черновик условий",
  participants: [{ role: "customer", name: "Демо Заказчик", duty: "оплата и условия" }, { role: "supplier", name: "Демо Исполнитель", duty: "дата и услуга" }],
  hold: { status: "active", expires_at: expires },
  quote: { quote_id: "quote-current", honorarium_rub: 80000, commission_rub: 12000, total_rub: 92000, customer_ack: true, supplier_ack: true },
  active_offer_version_id: "v2", accepted_offer_version_id: "v2", renegotiation_pending: false,
  offer_versions: [
    { id: "v1", quote_id: "quote-previous", honorarium_rub: 50000, total_rub: 57500, customer_ack: true, supplier_ack: true, is_active: false, is_accepted: false },
    { id: "v2", quote_id: "quote-current", honorarium_rub: 80000, total_rub: 92000, customer_ack: true, supplier_ack: true, is_active: true, is_accepted: true },
  ],
  contract: { id: "contract", customer_signed: false, supplier_signed: false, body: longBody }, payment: null,
  messages: [{ id: "system", kind: "system", body: "Дата удерживается" }, { id: "party", kind: "chat", body: "Уточним условия" }, { id: "operator", kind: "operator", body: "Оператор на связи" }],
};

async function setup(page: Page, data: unknown) {
  let mutations = 0;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!["127.0.0.1", "localhost"].includes(url.hostname) && url.protocol !== "data:") return route.abort();
    const api = url.pathname.startsWith("/api/") || url.origin === process.env.BOOKER_API_URL;
    if (!api) return route.continue();
    const headers = {"access-control-allow-origin":"*","access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,OPTIONS"};
    if (route.request().method() === "OPTIONS") return route.fulfill({status:204,headers});
    if (route.request().method() !== "GET") { mutations++; return route.abort(); }
    const path = url.pathname.replace(/^\/api\//,"/");
    if (path === `/deal-room/${booking}`) return route.fulfill({json:data,headers});
    return route.continue();
  });
  await page.goto(`/deals/${booking}`);
  await expect(page.getByRole("heading",{name:fixture.event_title})).toBeVisible();
  return () => mutations;
}

for (const width of [320,390,430,1440]) {
  test(`deal room clarity at ${width}px`, async ({page}, info) => {
    await page.setViewportSize({width,height:width === 1440 ? 900 : 844});
    const writes = await setup(page,fixture);
    const steps = page.getByRole("list",{name:"Этапы сделки"});
    const tabs = page.getByRole("tablist",{name:"Разделы сделки"});
    const selected = tabs.getByRole("tab",{name:"Сводка"});
    const chat = tabs.getByRole("tab",{name:"Чат"});
    const audit = await selected.evaluate((el) => ({selected:getComputedStyle(el).backgroundColor, other:getComputedStyle(el.nextElementSibling!).backgroundColor}));
    const stageSizes = await steps.locator("small").evaluateAll(els=>els.map(e=>parseFloat(getComputedStyle(e).fontSize)));
    await page.screenshot({path:info.outputPath("summary.png"),animations:"disabled"});
    await expect(steps.getByRole("listitem")).toHaveCount(5);
    await expect(steps.locator('[aria-current="step"]')).toContainText("Договор");
    await expect(steps.locator(".done")).toHaveCount(2);
    await expect(steps.getByText("Завершён",{exact:true})).toHaveCount(2);
    await expect(steps.getByText("Текущий этап",{exact:true})).toHaveCount(1);
    await expect(steps.getByText("Не начат",{exact:true})).toHaveCount(2);
    await expect(tabs.getByRole("tab")).toHaveCount(7);
    if (width < 768) {
      await steps.focus();
      await expect(steps).toBeFocused();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => steps.evaluate(el => el.scrollLeft)).toBeGreaterThan(0);
    }
    await selected.focus(); await page.keyboard.press("ArrowRight");
    await expect(chat).toBeFocused(); await expect(chat).toHaveAttribute("aria-selected","true");
    const chatPanel = page.getByRole("tabpanel",{name:"Чат"});
    await expect(chatPanel.getByText("Уточним условия")).toBeVisible();
    const messages = await chatPanel.locator(".msg").evaluateAll(els=>els.map(e=>({label:e.querySelector("strong")?.textContent, bg:getComputedStyle(e).backgroundColor, border:getComputedStyle(e).borderLeftStyle})));
    await page.screenshot({path:info.outputPath("chat.png"),animations:"disabled"});
    await tabs.getByRole("tab",{name:"Условия"}).click();
    const terms = page.getByRole("tabpanel",{name:"Условия"});
    await expect(terms.getByText("quote-current",{exact:true})).toBeVisible();
    await page.screenshot({path:info.outputPath("terms.png"),animations:"disabled"});
    const versionCurrent = terms.getByRole("list",{name:"История версий условий"}).locator("li").filter({hasText:"quote-current"});
    const versionPrevious = terms.getByRole("list",{name:"История версий условий"}).locator("li").filter({hasText:"quote-previous"});
    await tabs.getByRole("tab",{name:"Документы"}).click();
    await expect(page.getByRole("tabpanel",{name:"Документы"}).locator("pre")).toHaveText(longBody, {useInnerText:true});
    await page.evaluate(()=>window.scrollTo({top:350,behavior:"instant"}));
    const geometry = await page.evaluate(()=>({headerBottom:document.querySelector("header.top")!.getBoundingClientRect().bottom, overflow:document.documentElement.scrollWidth>innerWidth}));
    await page.screenshot({path:info.outputPath("documents-scroll.png"),animations:"disabled"});
    console.log(JSON.stringify({width,audit,stageSizes,messages,geometry}));
    expect.soft(audit.selected).not.toBe(audit.other);
    expect.soft(stageSizes.every(n=>n>=11)).toBe(true);
    expect.soft(messages[0].bg).not.toBe(messages[1].bg);
    expect.soft(messages.map(m=>m.label)).toEqual(["Система:","Участник:","Оператор:"]);
    expect.soft(messages.map(m=>m.border)).toEqual(["dashed","solid","double"]);
    expect.soft(geometry.overflow).toBe(false);
    if(width<768) expect.soft(geometry.headerBottom).toBeLessThanOrEqual(0);
    await tabs.getByRole("tab",{name:"Условия"}).click();
    await expect.soft(versionCurrent).toContainText("Текущая версия");
    await expect.soft(versionPrevious).toContainText("Прежняя версия");
    const facts = page.getByRole("group",{name:"Текущее предложение"});
    await expect.soft(facts.getByText("92 000 ₽",{exact:true})).toBeVisible({timeout:1000});
    await expect.soft(facts.getByText(/Удержание до/)).toBeVisible({timeout:1000});
    await expect.soft(facts.locator("time")).toHaveAttribute("datetime",expires,{timeout:1000});
    await expect(page.getByRole("link",{name:"К событию"})).toHaveAttribute("href",`/events/${eventId}`);
    const action = width < 1024 ? page.locator(".sticky-cta").getByRole("button",{name:"Подписать договор",exact:true}) : page.locator(".deal-aside").getByRole("button",{name:"Подписать договор",exact:true});
    await expect(action).toBeVisible();
    await expect(page.getByRole("button",{name:"Подписать договор",exact:true})).toHaveCount(1);
    expect(writes()).toBe(0);
  });
}

test("previous ACK must not imply the active version is agreed, no hold is invented",async({page},info)=>{
  await page.setViewportSize({width:390,height:844});
  const data={...fixture,status:"Negotiation",next_step:"Подтвердить условия обеими сторонами",hold:null,contract:null,accepted_offer_version_id:null,renegotiation_pending:true,
    quote:{...fixture.quote,supplier_ack:false},offer_versions:[fixture.offer_versions[0],{...fixture.offer_versions[1],is_accepted:false,supplier_ack:false}]};
  const writes=await setup(page,data);
  await expect(page.getByRole("group",{name:"Текущее предложение"}).getByText(/Удержание до/)).toHaveCount(0);
  await expect(page.getByRole("group",{name:"Текущее предложение"}).locator("time")).toHaveCount(0);
  await expect.soft(page.locator(".deal-next-step").getByText(/Вы подтвердили текущую версию/)).toBeVisible({timeout:1000});
  await page.getByRole("tab",{name:"Условия"}).click();
  const terms=page.getByRole("tabpanel",{name:"Условия"});
  const versions=terms.getByRole("list",{name:"История версий условий"});
  await expect.soft(versions.locator("li").filter({hasText:"quote-current"})).toContainText("Исполнитель: ожидается подтверждение");
  await expect.soft(versions.locator("li").filter({hasText:"quote-previous"})).toContainText("Исполнитель: подтвердил");
  await expect(page.locator(".sticky-cta").getByRole("button",{name:"Открыть переписку",exact:true})).toBeVisible();
  await page.screenshot({path:info.outputPath("renegotiation.png"),animations:"disabled"});
  expect(writes()).toBe(0);
});
