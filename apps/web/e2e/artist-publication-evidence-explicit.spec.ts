import { expect,test } from "@playwright/test";
import { API_BASE, register, postJson, injectSession } from "./helpers";
import { execFileSync } from "node:child_process";

test("artist media evidence requires explicit source and rights, preserving existing stored evidence until save",async({browser,request,baseURL},info)=>{
  test.setTimeout(120_000);
  const api=new URL(API_BASE), web=new URL(baseURL!);
  const db=process.env.BOOKER_DATABASE_URL||"";
  if(process.env.BOOKER_RUNTIME_ENV!=="test"||process.env.BOOKER_ALLOW_DEMO_SEED!=="1"||!db.startsWith("sqlite:////tmp/")||!process.env.BOOKER_UPLOAD_DIR?.startsWith("/tmp/")||!process.env.BOOKER_E2E_TOKEN_CACHE?.startsWith("/tmp/")||process.env.BOOKER_PAYMENT_PROVIDER!=="stub"||process.env.BOOKER_EMAIL_PROVIDER!=="disabled"||(process.env.BOOKER_SMS_PROVIDER||"disabled")!=="disabled"||(process.env.BOOKER_PUSH_PROVIDER||"disabled")!=="disabled"||api.protocol!=="http:"||web.protocol!=="http:"||api.origin===web.origin||api.hostname!=="127.0.0.1"||web.hostname!=="127.0.0.1"||api.port==="8000"||web.port==="3000"||process.env.BOOKER_CORS_ORIGINS!==web.origin)throw Error("isolated fixtures only");
  const owner=await register(request,"df20-owner@booker.test","Демо владелец"),viewer=await register(request,"df20-viewer@booker.test","Демо наблюдатель");
  const org=await postJson<{id:string}>(request,"/orgs",owner.token,{name:"Демо проверка медиа",kind:"artist",city:"Москва"});
  const headers={Authorization:`Bearer ${owner.token}`,"X-Booker-Org":org.id};
  const create=(name:string)=>postJson<{id:string}>(request,"/artists",owner.token,{organization_id:org.id,name,category:"dj",city:"Москва"},org.id);
  const blank=await create("Демо без медиа"),known=await create("Демо сохранённые права");
  await postJson(request,`/orgs/${org.id}/members`,owner.token,{user_id:viewer.user_id,role:"viewer"},org.id);
  const oldEvidence={media_url:"/design/puzzle-dj.png",media_source_url:"/design/puzzle-venue.png",media_rights_status:"licensed",rights_attested:true,calendar_confirmed_through:new Date(Date.now()+90*86400000).toISOString()};
  await expect(await request.put(API_BASE+`/artists/${known.id}/publication-evidence`,{headers,data:oldEvidence})).toBeOK();
  const stored=(id:string)=>JSON.parse(execFileSync("python3",["-c",'import sqlite3,json,sys; c=sqlite3.connect(sys.argv[1]); print(json.dumps(c.execute("select media_url,media_source_url,media_rights_status,media_rights_attested_at,publication_enabled,calendar_confirmed_through from artists where id=?",(sys.argv[2],)).fetchone()))',db.slice("sqlite:///".length),id],{encoding:"utf8"}));
  const before=stored(known.id),emptyBefore=stored(blank.id);
  expect(before.slice(0,3)).toEqual([oldEvidence.media_url,oldEvidence.media_source_url,oldEvidence.media_rights_status]);
  for(const viewport of [{width:320,height:720},{width:390,height:844},{width:1440,height:900}]) {
    const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    let writes:unknown[]=[];let unexpected=0;
    try{
      await context.route(url=>url.protocol==="http:"||url.protocol==="https:",async route=>{
        const req=route.request(),u=new URL(req.url());if(u.origin!==api.origin&&u.origin!==web.origin)return route.abort();
        if(["GET","OPTIONS","HEAD"].includes(req.method()))return route.continue();
        if(u.pathname==="/analytics/events")return route.abort();
        if(u.origin===api.origin&&u.pathname===`/artists/${blank.id}/publication-evidence`&&req.method()==="PUT"){writes.push(req.postDataJSON());return route.continue();}
        unexpected++;return route.abort();
      });
      const page=await context.newPage();await injectSession(page,owner.token,org.id);
      await page.goto("/cabinet/performer");await page.locator("#publication-controls > summary").click();
      const widget=page.locator("section.dashboard-widget",{has:page.getByRole("heading",{name:"Публикация в каталоге",exact:true})});
      const select=widget.locator("select").filter({has:page.locator(`option[value="${blank.id}"]`)});
      await select.selectOption(blank.id);
      const form=widget.getByTestId("performer-publication-evidence-form"),media=form.getByLabel("Медиа URL"),source=form.getByLabel("Источник медиа"),rights=form.getByLabel("Права"),save=form.getByRole("button",{name:"Сохранить доказательства"});
      {await expect(media).toHaveValue("");await expect(source).toHaveValue("");await expect(rights).toHaveValue("");expect(await form.evaluate(el=>(el as HTMLFormElement).checkValidity())).toBe(false);await save.click();expect(writes).toEqual([]);}
      await form.scrollIntoViewIfNeeded();await form.screenshot({path:info.outputPath(`${viewport.width}-blank-after.png`)});
      // Deliberately dirty profile A without saving; a rapid target change must never carry evidence into B.
      await media.fill("/design/puzzle-venue.png");await source.fill("/design/puzzle-dj.png");await rights.selectOption("official_permission");
      await select.selectOption(known.id);await expect(media).toHaveValue(oldEvidence.media_url);
      {await expect(source).toHaveValue("");await expect(rights).toHaveValue("");await expect(form.getByText(/подтвердите источник и права заново/i)).toBeVisible();await save.click();expect(writes).toEqual([]);}
      await form.screenshot({path:info.outputPath(`${viewport.width}-known-after.png`)});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(viewport.width);expect(stored(known.id)).toEqual(before);
      await select.selectOption(blank.id);await expect(media).toHaveValue("");await expect(source).toHaveValue("");await expect(rights).toHaveValue("");expect(writes).toEqual([]);expect(stored(blank.id)).toEqual(emptyBefore);
      if(viewport.width===1440){await media.fill("/design/puzzle-dj.png");await save.click();expect(writes).toEqual([]);await source.fill("/design/puzzle-venue.png");await save.click();expect(writes).toEqual([]);await rights.selectOption("licensed");const response=page.waitForResponse(r=>r.url()===api.origin+`/artists/${blank.id}/publication-evidence`&&r.request().method()==="PUT");await save.click();expect((await response).status()).toBe(200);expect(writes).toHaveLength(1);expect(writes[0]).toMatchObject({media_url:"/design/puzzle-dj.png",media_source_url:"/design/puzzle-venue.png",media_rights_status:"licensed",rights_attested:true});expect(stored(blank.id).slice(0,3)).toEqual(["/design/puzzle-dj.png","/design/puzzle-venue.png","licensed"]);}
      else expect(stored(blank.id)).toEqual(emptyBefore);
      expect(unexpected).toBe(0);expect((await request.get(api.origin+`/artists/${blank.id}`)).status()).toBe(404);
      const viewerPage=await context.newPage();await injectSession(viewerPage,viewer.token,org.id);await viewerPage.goto("/cabinet/performer");await viewerPage.locator("#publication-controls > summary").click();await expect(viewerPage.getByTestId("performer-publication-status")).toBeVisible();await expect(viewerPage.getByTestId("performer-publication-evidence-form")).toHaveCount(0);
    }finally{await context.close();}
  }
  expect(stored(known.id)).toEqual(before);expect((await request.get(api.origin+`/artists/${known.id}`)).status()).toBe(404);
});
