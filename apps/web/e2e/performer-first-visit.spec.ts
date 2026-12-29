import { expect, test } from "@playwright/test";
import { API_BASE, injectSession, postJson, register } from "./helpers";

for (const width of [320, 390, 1440]) test(`artist first visit and first slot ${width}px`, async ({browser, request, baseURL}, info) => {
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect([new URL(API_BASE).hostname, new URL(baseURL!).hostname]).toEqual(["127.0.0.1", "127.0.0.1"]);
  const user = await register(request, `first-visit-${width}-${Date.now()}@booker.test`, "First visit artist");
  const org = await postJson<{id:string}>(request, "/orgs", user.token, {name:"Первый визит · тест",kind:"artist"});
  const context = await browser.newContext({baseURL, viewport:{width,height:width===1440?900:844},serviceWorkers:"block",reducedMotion:"reduce",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  try {
    await context.route(/^https?:\/\//,route=>[new URL(API_BASE).origin,new URL(baseURL!).origin].includes(new URL(route.request().url()).origin)?route.continue():route.abort());
    const page=await context.newPage();
    await injectSession(page,user.token,org.id);
    async function capture(name:string) {
      await page.evaluate(()=>document.fonts.ready);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      await page.screenshot({path:info.outputPath(`${name}-${width}.png`),fullPage:true});
    }
    await page.goto("/cabinet/performer");
    await expect(page.getByRole("heading",{name:"Кабинет артиста"})).toBeVisible();
    await expect(page.getByText("Пока нет личных заявок.",{exact:false})).toBeVisible();
    const dates=page.getByRole("region",{name:"Открытые слоты"});
    await expect(dates.getByText("Пока нет открытых дат.")).toBeVisible();
    await expect(page.getByRole("link",{name:"Настроить профиль",exact:true})).toHaveAttribute("href","/cabinet/performer/services");
    await expect(page.getByText("8 пунктов к заполнению",{exact:true})).toBeVisible();
    await capture("first-visit-no-profile");
    const artist=await postJson<{id:string}>(request,"/artists",user.token,{organization_id:org.id,name:"Тестовый артист",category:"dj",city:"Москва"},org.id);
    await page.reload();
    await expect(page.getByTestId("performer-draft-banner")).toBeVisible();
    await expect(dates.getByText("Пока нет открытых дат.")).toBeVisible();
    await expect(page.getByRole("link",{name:"Смотреть профиль",exact:true})).toHaveCount(0);
    await expect(page.getByRole("link",{name:"Настроить профиль",exact:true})).toHaveAttribute("href","/cabinet/performer/services");
    await capture("draft-no-slot");
    let anonymousProfileReads=0;
    page.on("request",r=>{if(r.url()===`${API_BASE}/artists/${artist.id}`&&r.method()==="GET"&&!r.headers().authorization) anonymousProfileReads++;});
    await page.getByRole("link",{name:"Настроить профиль",exact:true}).click();
    await expect(page).toHaveURL(/\/cabinet\/performer\/services$/);
    await expect(page.getByTestId("performer-portfolio-summary")).toContainText("Тестовый артист");
    expect(anonymousProfileReads).toBe(0);
    await page.goto("/cabinet/performer");
    await dates.getByRole("link",{name:"Настроить доступность →"}).click();
    const calendar=page.getByTestId("performer-calendar-overview");
    await expect(calendar.locator(".workspace-calendar-summary span").filter({hasText:"Открытых слотов"}).locator("strong")).toHaveText("0");
    await capture("calendar-empty");
    const start=new Date(Date.now()+7*86400000);
    await postJson(request,"/slots",user.token,{resource_type:"artist",resource_id:artist.id,starts_at:start.toISOString(),ends_at:new Date(start.getTime()+3600000).toISOString()},org.id);
    await page.reload();
    await expect(calendar.locator(".workspace-calendar-summary span").filter({hasText:"Открытых слотов"}).locator("strong")).toHaveText("1");
    await expect(calendar.getByTestId("performer-open-slot-actions")).toBeVisible();
    await capture("calendar-first-slot");
    await page.goto("/cabinet/performer");
    await expect(dates.locator(".workspace-open-dates a").first()).toBeVisible();
    await capture("dashboard-first-slot");
  } finally {await context.close();}
});
