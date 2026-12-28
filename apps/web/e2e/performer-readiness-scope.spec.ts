import { expect, test } from "@playwright/test";
import { API_BASE } from "./helpers";

const org={id:"readiness-fixture-org",name:"Демо агентство",kind:"artist",role:"owner"};
const a={resource_type:"artist",resource_id:"readiness-artist-a",label:"Артист A"};
const b={resource_type:"artist",resource_id:"readiness-artist-b",label:"Артист B"};
const valid=(artistId:string,complete:boolean)=>({
  applicable:true,resource_type:"artist",resource_id:artistId,score:complete?100:50,
  eligible:complete,publication_enabled:complete,publication_state_version:0,
  items:[{id:"catalog_profile",label:"Создан профиль поставщика",done:true},
    {id:"publication_enabled",label:"Публичная карточка включена владельцем",done:complete}],
});
const variants=["mismatch-ready","mismatch-draft","matched","singleton","absent","failed","viewer-draft"] as const;
for(const mode of variants){
  test(`performer profile readiness binds exact dashboard target: ${mode}`,async({browser,baseURL})=>{
    test.setTimeout(90_000);
    const web=new URL(baseURL!),api=new URL(API_BASE);
    expect(web.hostname).toBe("127.0.0.1");expect(api.hostname).toBe("127.0.0.1");
    for(const width of [390,1440]){
      const context=await browser.newContext({baseURL,viewport:{width,height:width===390?844:900},
        reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
      try{
        let compFailure=mode==="failed",writes=0,compReads=0;
        const targets=mode==="absent"?[]:(mode==="singleton"||mode==="viewer-draft")?[a]:[a,b];
        await context.addInitScript(({origin,orgId,stored})=>{
          if(location.origin!==origin)return;
          localStorage.setItem("booker.token","readiness-fixture-session");
          localStorage.setItem("booker.org",orgId);
          localStorage.setItem(`booker.performer.selectedArtist.${orgId}`,stored);
        },{origin:web.origin,orgId:org.id,stored:b.resource_id});
        await context.route(url=>url.protocol==="http:"||url.protocol==="https:",route=>{
          const req=route.request(),url=new URL(req.url());
          if(url.origin!==api.origin)return url.origin===web.origin?route.continue():route.abort();
          const headers={"Access-Control-Allow-Origin":web.origin,"Access-Control-Allow-Headers":"authorization,content-type,x-booker-org","Access-Control-Allow-Methods":"GET,OPTIONS"};
          const reply=(json:unknown,status=200)=>route.fulfill({status,headers,json});
          if(req.method()==="OPTIONS")return route.fulfill({status:204,headers});
          if(req.method()!=="GET"){if(url.pathname!=="/analytics/events")writes++;return reply({detail:"read only"},405);}
          if(url.pathname==="/me")return reply({email:"readiness@example.invalid",organizations:[{...org,role:mode==="viewer-draft"?"viewer":"owner"}],active_organization_id:org.id});
          if(url.pathname.endsWith("/calendar-targets"))return reply({items:targets});
          if(url.pathname.endsWith("/supply-completeness")){
            compReads++;
            if(compFailure)return reply({detail:"Temporary readiness read failure"},503);
            if(mode==="absent")return reply({applicable:true,score:0,eligible:false,items:[
              {id:"catalog_profile",label:"Создан профиль поставщика",done:false},
              {id:"publication_enabled",label:"Публичная карточка включена владельцем",done:false},
            ]});
            if(mode==="mismatch-ready")return reply(valid(b.resource_id,true));
            if(mode==="mismatch-draft")return reply(valid(b.resource_id,false));
            return reply(valid(a.resource_id,mode!=="singleton"&&mode!=="viewer-draft"));
          }
          const artist=targets.find(t=>url.pathname===`/artists/${t.resource_id}`);
          if(artist)return reply({id:artist.resource_id,name:artist.label,category:"dj",city:"Москва",rider:{},tariffs:[],slots:[],publication_enabled:false,publication_eligible:false});
          if(url.pathname.endsWith("/reputation"))return reply({review_count:0,show_rating:false});
          return reply({items:[]});
        });
        const page=await context.newPage();
        await page.goto("/cabinet/performer",{waitUntil:"domcontentloaded"});
        const main=page.locator("main.cabinet-reference");
        const metric=main.locator(".cabinet-metric").last();
        await expect(metric).toBeVisible({timeout:15000});
        if(mode==="mismatch-ready"||mode==="mismatch-draft"||mode==="failed"){
          await expect(metric.locator(".cabinet-metric-value")).toHaveText("—");
          await expect(main.getByTestId("performer-draft-banner")).toHaveCount(0);
          await expect(main.locator(".workspace-profile-score")).toHaveCount(0);
          await expect(main.getByTestId("performer-onboarding")).toHaveCount(0);
          await expect(main.getByRole("alert").filter({hasText:"Не удалось подтвердить готовность профиля"})).toBeVisible();
        }
        if(mode==="failed"){
          const before=compReads;compFailure=false;
          await main.getByRole("button",{name:"Повторить загрузку профиля"}).click();
          await expect.poll(()=>compReads).toBe(before+1);
        }
        if(mode==="matched"||mode==="failed"){
          await expect(metric.locator(".cabinet-metric-value")).toHaveText("100%");
          await expect(main.locator(".workspace-profile-score")).toContainText("100%");
          await expect(main.getByTestId("performer-draft-banner")).toHaveCount(0);
        }
        if(mode==="singleton"||mode==="viewer-draft"){
          await expect(metric.locator(".cabinet-metric-value")).toHaveText("50%");
          await expect(main.getByTestId("performer-draft-banner")).toBeVisible();
          await expect(main.locator(".workspace-profile-score")).toContainText("50%");
        }
        if(mode==="absent"){
          await expect(metric.locator(".cabinet-metric-value")).toHaveText("0%");
          await expect(main.locator(".workspace-profile-score")).toContainText("0%");
          await expect(main.getByTestId("performer-draft-banner")).toHaveCount(0);
          await expect(main.getByText("Готово к выдаче",{exact:true})).toHaveCount(0);
        }
        const hero=main.locator(":scope > .cabinet-hero > .cabinet-hero-actions");
        if(mode==="matched"||mode==="failed") {
          await expect(hero.getByRole("link",{name:"Смотреть профиль"})).toHaveAttribute("href",`/artists/${a.resource_id}`);
        } else {
          await expect(hero.getByRole("link",{name:"Смотреть профиль"})).toHaveCount(0);
          if(mode==="viewer-draft") await expect(hero.getByRole("link",{name:"Настроить профиль"})).toHaveCount(0);
          else await expect(hero.getByRole("link",{name:"Настроить профиль"})).toHaveAttribute("href","/cabinet/performer/services");
        }
        if(targets.length>1){
          await expect(metric).toContainText("Артист A");
          await expect(main.getByText("Профиль в сводке: Артист A",{exact:true})).toBeVisible();
          // Stored B remains scoped to the existing private selector rather than
          // silently replacing the named A summary.
          await main.locator("#publication-controls > summary").click();
          await expect(main.getByTestId("performer-portfolio-summary")).toContainText("Артист B");
          await expect(main.getByText("Профиль в сводке: Артист A",{exact:true})).toBeVisible();
        }else await expect(main.getByText("Профиль в сводке:",{exact:false})).toHaveCount(0);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
        expect(writes).toBe(0);
      }finally{await context.close();}
    }
  });
}
