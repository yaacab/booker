import { expect, test } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

test("favorites list shows no false counts on failed read and recovers without mutation", async ({ page, request }) => {
  const api = new URL(API_BASE);
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      api.protocol !== "http:" || api.hostname !== "127.0.0.1" || api.port === "8000") {
    throw new Error("Favorites retry requires isolated synthetic test SQLite");
  }
  const customer = await login(request, DEMO_ACCOUNTS.customer);
  const artist = await login(request, DEMO_ACCOUNTS.artist);
  const org = (await fetchMe(request, customer.token)).organizations.find((item) => item.kind === "customer");
  if (!org || !artist.artist_id) throw new Error("Missing synthetic customer or artist fixture");
  const headers = { Authorization: `Bearer ${customer.token}`, "X-Booker-Org": org.id };
  const created = await request.post(`${API_BASE}/favorites`, {
    headers, data: { target_type: "artist", target_id: artist.artist_id },
  });
  expect(created.status()).toBe(201);
  const initial = await request.get(`${API_BASE}/favorites`, { headers });
  expect(initial.status()).toBe(200);
  const expectedItems = ((await initial.json()) as { items: { target_id: string; target_type: string }[] }).items;
  expect(expectedItems.some((item) => item.target_id === artist.artist_id)).toBe(true);
  await injectSession(page, customer.token, org.id);
  let allowRead = false;
  const mutations: string[] = [];
  const readOrgs: (string | undefined)[] = [];
  await page.route((url) => url.origin === api.origin && /^\/favorites(?:\/[^/]+)?$/.test(url.pathname), async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      readOrgs.push(route.request().headers()["x-booker-org"]);
      if (!allowRead) {
        await route.fulfill({ status: 503, json: { detail: "synthetic failure" },
          headers: { "Access-Control-Allow-Origin": new URL(page.url()).origin } });
        return;
      }
    } else if (method !== "OPTIONS") mutations.push(method);
    await route.continue();
  });
  const failed = page.waitForResponse((response) => response.request().method() === "GET" &&
    response.url() === `${API_BASE}/favorites` && response.status() === 503);
  await page.goto("/cabinet/customer/favorites");
  await failed;
  const alert = page.getByRole("alert").filter({ hasText: "Сервис временно недоступен" });
  await expect(alert).toBeVisible();
  await expect(page.getByRole("group", { name: "Тип избранного" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Здесь будут ваши любимые" })).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Повторить загрузку избранного" });
  await expect(retry).toBeVisible();
  expect(mutations).toEqual([]);

  allowRead = true;
  const recovered = page.waitForResponse((response) => response.request().method() === "GET" &&
    response.url() === `${API_BASE}/favorites` && response.status() === 200);
  await retry.click();
  await recovered;
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Тип избранного" })).toBeVisible();
  const expectedArtists = expectedItems.filter((item) => item.target_type === "artist").length;
  await expect(page.locator(".saved-profile-card")).toHaveCount(expectedArtists);
  await expect(page.getByRole("link", { name: "Открыть профиль: DJ Nova", exact: true })).toBeVisible();
  await page.getByRole("checkbox", { name: "Режим сравнения" }).check();
  await page.getByRole("checkbox", { name: "Сравнить: DJ Nova" }).check();
  await expect(page.getByRole("checkbox", { name: "Сравнить: DJ Nova" })).toBeChecked();
  await expect(page.getByRole("status").filter({ hasText: "Выбрано: 1" })).toBeVisible();
  expect(mutations).toEqual([]);
  expect(new Set(readOrgs)).toEqual(new Set([org.id]));
  const removal = page.getByRole("button", { name: "Убрать из избранного" }).first();
  await expect(removal).toBeVisible();
  const deleted = page.waitForResponse(response => response.request().method() === "DELETE" && response.url().startsWith(`${API_BASE}/favorites/`) && response.ok());
  await removal.click({ position: { x: 8, y: 8 } });
  await deleted;
  await expect(page.locator(".saved-profile-card")).toHaveCount(expectedArtists - 1);
  expect(mutations).toEqual(["DELETE"]);
});

// Synthetic, intercepted read states only. No mutation in this evidence test.
test("customer collection responsive states and target geometry", async ({ browser, baseURL }, info) => {
  test.setTimeout(150_000);
  const api = new URL(API_BASE);
  for (const width of [320,390,1440]) {
    const context = await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      let state: "loading"|"empty"|"error"|"populated" = "empty", release: (()=>void)|undefined;
      let writes=0;
      const favorites=[{id:"fav1",target_type:"artist",target_id:"art1",name:"DJ Nova",city:"Москва"},{id:"fav2",target_type:"artist",target_id:"art2",name:"Живой звук",city:"Москва"},{id:"fav3",target_type:"venue",target_id:"venue1",name:"Северная терраса",city:"Москва"}];
      const searches=[{id:"s1",name:"DJ на корпоратив",query_params:{kind:"artist",city:"Москва",budget_max:45000,guests:80},search_path:"/search?kind=artist&city=Москва",notify_consent:false,created_at:"2026-12-01T10:00:00Z"},{id:"s2",name:"Площадка на юбилей",query_params:{kind:"venue",city:"Москва",budget_max:100000},search_path:"/search?kind=venue&city=Москва",notify_consent:true}];
      await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
        const u=new URL(route.request().url()), method=route.request().method();
        if(u.origin!==api.origin)return u.origin===new URL(baseURL!).origin?route.continue():route.abort();
        const headers={"access-control-allow-origin":"*","access-control-allow-headers":"content-type,authorization,x-booker-org","access-control-allow-methods":"GET,OPTIONS"};
        if(method==="OPTIONS")return route.fulfill({status:204,headers});
        const reply=(json:unknown,status=200)=>route.fulfill({status,headers,json});
        if(u.pathname==="/analytics/events"&&method==="POST")return route.fulfill({status:204,headers});
        if(method!=="GET"){writes++;return reply({detail:"Unexpected mutation"},500);}
        if(u.pathname==="/me")return reply({email:"fixture@booker.test",organizations:[{id:"org-fixture",kind:"customer",role:"owner",name:"Fixture"}],active_organization_id:"org-fixture"});
        if(u.pathname==="/favorites"||u.pathname==="/saved-searches"){
          if(state==="loading")await new Promise<void>(resolve=>{release=resolve;});
          if(state==="error")return reply({detail:"Synthetic failure"},503);
          return reply({items:state==="populated"?(u.pathname==="/favorites"?favorites:searches):[]});
        }
        if(u.pathname.startsWith("/artists/")||u.pathname.startsWith("/venues/"))return reply({category:"dj",tariffs:[{honorarium_rub:45000}]});
        return reply({items:[]});
      });
      await context.addInitScript(()=>{localStorage.setItem("booker.token","synthetic-customer");localStorage.setItem("booker.org","org-fixture");});
      const page=await context.newPage();
      for(const path of ["favorites","saved-searches"]){
        const main=page.locator("main").filter({has:page.getByRole("heading",{name:path==="favorites"?"Избранное":"Сохранённые поиски",exact:true})});
        const empty=main.getByRole("heading",{name:path==="favorites"?"Здесь будут ваши любимые":"Пока нет сохранённых поисков"});
        const loading=main.getByRole("status").filter({hasText:path==="favorites"?"Загрузка избранного":"Загружаем ваши подборки"});
        state="loading"; release=undefined; await page.goto(`/cabinet/customer/${path}`);
        await expect(loading).toBeVisible(); await expect(empty).toBeHidden(); await page.screenshot({path:info.outputPath(`${width}-${path}-loading.png`),fullPage:true});
        await expect.poll(()=>Boolean(release)).toBe(true);state="empty";release!();await expect(empty).toBeVisible();
        await page.screenshot({path:info.outputPath(`${width}-${path}-empty.png`),fullPage:true});
        state="error";await page.reload();await expect(main.getByRole("alert")).toBeVisible();await expect(empty).toBeHidden();
        const retry=main.getByRole("button",{name:/Повторить загрузку/}); await expect(retry).toBeVisible(); await page.screenshot({path:info.outputPath(`${width}-${path}-error.png`),fullPage:true});
        state="populated";await retry.click();await expect(main.getByRole("alert")).toBeHidden();
        if(path==="favorites"){
          await expect(main.getByRole("link",{name:"Открыть профиль: DJ Nova",exact:true})).toBeVisible();
          await main.getByRole("checkbox",{name:"Режим сравнения"}).check();
          const box=main.getByRole("checkbox",{name:"Сравнить: DJ Nova"});await box.check();await expect(box).toBeChecked();
          const heart=main.getByRole("button",{name:"Убрать из избранного"}).first();await expect(heart).toBeVisible();
          const g=await heart.boundingBox();const b=await box.locator("..").boundingBox();console.log(JSON.stringify({width,path,heart:g,checkboxLabel:b}));
          expect(g!.width).toBeGreaterThanOrEqual(44);expect(g!.height).toBeGreaterThanOrEqual(44);
          expect(b!.width).toBeGreaterThanOrEqual(44);expect(b!.height).toBeGreaterThanOrEqual(44);
          expect(b!.x+b!.width).toBeLessThanOrEqual(g!.x);
          for (const control of [heart, box.locator("..")]) {
            const hits = await control.evaluate(el => {
              const r=el.getBoundingClientRect();
              return [[8,8],[r.width-8,8],[8,r.height-8],[r.width-8,r.height-8],[r.width/2,r.height/2]].every(([x,y])=>{const target=document.elementFromPoint(r.x+x,r.y+y);return target===el||el.contains(target);});
            }); expect(hits).toBe(true);
          }
          await box.focus();await page.keyboard.press("Tab");await expect(heart).toBeFocused();
          expect(await heart.evaluate(el=>el.matches(":focus-visible")&&getComputedStyle(el).outlineStyle!=="none")).toBe(true);
          await page.keyboard.press("Shift+Tab");await expect(box).toBeFocused();
          expect(await box.evaluate(el=>el.matches(":focus-visible")&&getComputedStyle(el.parentElement!).outlineStyle!=="none")).toBe(true);
          await page.keyboard.press("Space");await expect(box).not.toBeChecked();
          await page.keyboard.press("Space");await expect(box).toBeChecked();
          // The expanded label, not a second focusable control, toggles the same checkbox.
          await box.locator("..").click({position:{x:4,y:4}});await expect(box).not.toBeChecked();
          await main.getByRole("button",{name:/Площадки/}).click();await expect(main.getByRole("link",{name:"Открыть профиль: Северная терраса",exact:true})).toBeVisible();await main.getByRole("button",{name:/Артисты/}).click();
        }else{
          await expect(main.getByRole("link",{name:"Открыть в каталоге: DJ на корпоратив"})).toBeVisible();
          await expect(main.getByRole("switch",{name:"Уведомления для поиска «DJ на корпоратив»"})).toHaveAttribute("aria-checked","false");
          await expect(main.getByRole("switch",{name:"Уведомления для поиска «Площадка на юбилей»"})).toHaveAttribute("aria-checked","true");
          const s=main.getByRole("switch").first();const d=main.getByRole("button",{name:/Удалить поиск/}).first();console.log(JSON.stringify({width,path,switch:await s.boundingBox(),remove:await d.boundingBox()}));
          const create=main.getByRole("button",{name:"Новый поиск"});await create.focus();await page.keyboard.press("Enter");await expect(main.getByLabel("Название",{exact:true})).toBeFocused();
          await page.screenshot({path:info.outputPath(`${width}-${path}-form.png`),fullPage:true});
        }
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
        await page.evaluate(()=>window.scrollTo(0,0));
        await page.screenshot({path:info.outputPath(`${width}-${path}-populated.png`),fullPage:true});
      }
      expect(writes).toBe(0);
    } finally { await context.close(); }
  }
});
