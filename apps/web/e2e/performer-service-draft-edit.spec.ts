import { expect, test } from "@playwright/test";
import { API_BASE, getJson, injectSession, postJson, register } from "./helpers";

type Service = {id:string;organization_id:string;resource_type:string;resource_id:string;title:string;description:string;honorarium_rub:number|null;published:boolean};
test("hidden service edit preserves binding, visibility and tariff; retries reconcile before writing", async ({browser,request,baseURL},info)=>{
  test.setTimeout(120_000);
  const api = new URL(API_BASE), web = new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1");expect(web.hostname).toBe("127.0.0.1");
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const stamp=Date.now();
  const owner=await register(request,`service-edit-${stamp}@booker.test`,"Владелец");
  const org=await postJson<{id:string}>(request,"/orgs",owner.token,{name:"Услуги синтетического артиста",kind:"artist"});
  const artist=await postJson<{id:string}>(request,"/artists",owner.token,{organization_id:org.id,name:"Синтетический артист",category:"dj"},org.id);
  const draft=await postJson<Service>(request,"/services",owner.token,{
    organization_id:org.id,resource_type:"artist",resource_id:artist.id,category_code:"dj",title:"Черновой сет",
    description:"Старое описание",honorarium_rub:50000,published:false,
  },org.id);
  await postJson<Service>(request,"/services",owner.token,{
    organization_id:org.id,resource_type:"artist",resource_id:artist.id,category_code:"dj",title:"Опубликованная услуга",
    description:"Не редактируем",published:true,
  },org.id);
  const manager=await register(request,`service-manager-${stamp}@booker.test`,"Менеджер");
  const viewer=await register(request,`service-viewer-${stamp}@booker.test`,"Наблюдатель");
  for(const [member,role] of [[manager,"manager"],[viewer,"viewer"]] as const){
    await postJson(request,`/orgs/${org.id}/members`,owner.token,{user_id:member.user_id,role},org.id);
  }
  const routePath=`/services/${draft.id}`;
  const expected={...draft};
  for(const [role,width,member] of [["owner",320,owner],["manager",390,manager],["viewer",1440,viewer]] as const){
    const context=await browser.newContext({baseURL,viewport:{width,height:width===1440?900:844},reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try{
      const page=await context.newPage();
      type Mode = "real"|"403"|"422"|"503-lost"|"503-no-write";
      let mode:Mode="real",failCheck=false;
      const mutations:Record<string,unknown>[]=[];
      const unexpected:string[]=[];
      await page.route(url=>["http:","https:"].includes(url.protocol), async r=>{
        const req=r.request(),url=new URL(req.url());
        if(url.origin!==api.origin&&url.origin!==web.origin)return r.abort();
        if(url.origin===api.origin&&url.pathname===routePath&&req.method()==="PATCH"){
          expect(url.searchParams.get("draft_only")).toBe("true");
          mutations.push(req.postDataJSON());
          if(mode==="real")return r.continue();
          if(mode==="503-lost"){const response=await r.fetch();expect(response.status()).toBe(200);}
          return r.fulfill({status:mode==="403"||mode==="422"?Number(mode):503,json:{detail:"Synthetic failure"},headers:{"Access-Control-Allow-Origin":web.origin}});
        }
        if(url.origin===api.origin&&url.pathname==="/services"&&req.method()==="GET"&&failCheck)
          return r.fulfill({status:503,json:{detail:"Synthetic list failure"},headers:{"Access-Control-Allow-Origin":web.origin}});
        if(!["GET","OPTIONS"].includes(req.method())){
          if(url.origin===api.origin&&url.pathname!=="/analytics/events")unexpected.push(req.method()+" "+url.pathname);
          return r.abort();
        }
        return r.continue();
      });
      await injectSession(page,member.token,org.id);
      await page.goto("/cabinet/performer/services");
      const list=page.getByTestId("performer-services-list");
      const card=list.locator("article").filter({has:page.getByText(expected.title,{exact:true})});
      await expect(card).toBeVisible({timeout:15_000});
      const publicCard=list.locator("article").filter({has:page.getByText("Опубликованная услуга",{exact:true})});
      await expect(publicCard.getByRole("button",{name:"Изменить черновик"})).toHaveCount(0);
      if(role==="viewer"){
        await expect(card.getByRole("button",{name:"Изменить черновик"})).toHaveCount(0);
        await expect(page.getByText("Только просмотр: услуги редактирует менеджер.")).toBeVisible();
        await page.screenshot({path:info.outputPath("viewer-1440-read-only.png"),fullPage:true});
      }else{
        await card.getByRole("button",{name:"Изменить черновик"}).click();
        const form=page.getByRole("form",{name:"Редактирование черновика услуги"});
        const title=form.getByRole("textbox",{name:"Название"});
        const desc=form.getByRole("textbox",{name:"Описание"});
        const price=form.getByRole("spinbutton",{name:/Гонорар/});
        const save=form.getByRole("button",{name:"Сохранить изменения"});
        await expect(title).toHaveValue(expected.title);
        const geometry=await form.evaluate(el=>{
          const box=el.getBoundingClientRect(), parent=el.parentElement!.getBoundingClientRect();
          return {width:box.width,parent:parent.width,controls:[...el.querySelectorAll("input,textarea,button")].map(c=>c.getBoundingClientRect().height)};
        });
        expect(geometry.width).toBeGreaterThanOrEqual(geometry.parent-1);
        for(const targetHeight of geometry.controls)expect(targetHeight).toBeGreaterThanOrEqual(44);
        await expect(desc).toHaveValue(expected.description);
        await expect(price).toHaveValue(expected.honorarium_rub==null?"":String(expected.honorarium_rub));
        await expect(save).toBeDisabled();
        await title.fill("   ");await expect(save).toBeDisabled();await title.fill(expected.title);
        await price.fill("1.5");await expect(save).toBeDisabled();await price.fill(expected.honorarium_rub==null?"":String(expected.honorarium_rub));
        await title.fill("Отменённое изменение");await form.getByRole("button",{name:"Отмена"}).click();
        await expect(card).toBeVisible();await expect(card.getByRole("button",{name:"Изменить черновик"})).toBeFocused();expect(mutations).toHaveLength(0);
        await card.getByRole("button",{name:"Изменить черновик"}).click();
        if(role==="owner"){
          await title.fill("Не сохранять в другом контексте");
          await page.evaluate(()=>localStorage.setItem("booker.org","different-synthetic-context"));
          await save.click();
          await expect(form).toHaveCount(0);
          expect(mutations).toHaveLength(0);
          await injectSession(page,member.token,org.id);
          await page.reload();
          await card.getByRole("button",{name:"Изменить черновик"}).click();
          await title.fill("Новый скрытый сет");await desc.fill("Описание обновлено");await price.fill("57000");
          for(const deny of ["403","422"] as const){
            mode=deny;
            const denied=page.waitForResponse(response=>new URL(response.url()).pathname===routePath&&response.request().method()==="PATCH");
            await save.click();expect((await denied).status()).toBe(Number(deny));
            await expect(save).toBeEnabled();
            await expect(form.getByRole("alert")).toBeVisible();
            await expect(title).toHaveValue("Новый скрытый сет");await expect(price).toHaveValue("57000");
          }
          await title.evaluate(el=>el.scrollIntoView({block:"center"}));
          await page.screenshot({path:info.outputPath("owner-320-denied-retained.png"),fullPage:true});
          mode="503-lost";await save.click();
          await expect(form).toHaveCount(0);
          expected.title="Новый скрытый сет";expected.description="Описание обновлено";expected.honorarium_rub=57000;
          expect(mutations).toEqual(Array(3).fill({title:expected.title,description:expected.description,honorarium_rub:57000}));
        }else{
          await desc.fill("");await price.fill("");
          mode="503-no-write";failCheck=true;await save.click();
          await expect(form.getByRole("button",{name:"Повторить проверку"})).toBeVisible();
          await expect(desc).toHaveValue("");await expect(price).toHaveValue("");
          expect(mutations).toHaveLength(1);
          await page.screenshot({path:info.outputPath("manager-390-uncertain.png"),fullPage:true});
          failCheck=false;await form.getByRole("button",{name:"Повторить проверку"}).click();
          await expect(form.getByText("Изменения не сохранены. Можно повторить сохранение.")).toBeVisible();
          expect(mutations).toHaveLength(1);
          mode="real";await save.click();await expect(form).toHaveCount(0);
          expected.description="";expected.honorarium_rub=null;
          expect(mutations).toEqual([{description:"",honorarium_rub:null},{description:"",honorarium_rub:null}]);
        }
        await expect(list.getByText(expected.title,{exact:true})).toBeVisible();
        await page.screenshot({path:info.outputPath(`${role}-${width}-saved.png`),fullPage:true});
        expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      }
      expect(unexpected).toEqual([]);
      const listReal=await getJson<{items:Service[]}>(request,`/services?organization_id=${org.id}`,owner.token,org.id);
      expect(listReal.items.find(item=>item.id===draft.id)).toEqual(expected);
      expect(expected.published).toBe(false);expect(expected.resource_id).toBe(artist.id);
      const publicList=await getJson<{items:Service[]}>(request,"/services/public",owner.token,org.id);
      expect(publicList.items.some(item=>item.id===draft.id)).toBe(false);
      const profile=await getJson<{tariffs:unknown[]}>(request,`/artists/${artist.id}`,owner.token,org.id);
      expect(profile.tariffs).toEqual([]);
    }finally{await context.close();}
  }
});
