import { expect, test, type Page } from "@playwright/test";
import { API_BASE, DEMO_ACCOUNTS, fetchMe, injectSession, login } from "./helpers";

test.beforeEach(async ({ baseURL }) => {
  if (process.env.BOOKER_RUNTIME_ENV !== "test" || process.env.BOOKER_ALLOW_DEMO_SEED !== "1" ||
      !process.env.BOOKER_DATABASE_URL?.startsWith("sqlite:////tmp/") ||
      new URL(API_BASE).hostname !== "127.0.0.1" || new URL(baseURL!).hostname !== "127.0.0.1") {
    throw new Error("Wordmark checks require the isolated synthetic E2E fixture");
  }
});

const cases=[
  {role:"guest",width:320,height:568,motion:"reduce",edition:"light"},
  {role:"customer",width:1440,height:900,motion:"no-preference",edition:"light"},
  {role:"artist",width:390,height:844,motion:"no-preference",edition:"black"},
  {role:"venue",width:390,height:844,motion:"reduce",edition:"light"},
] as const;
async function guard(page:Page,baseURL:string){
  await page.context().route(url=>url.protocol==="http:"||url.protocol==="https:",route=>{
    const u=new URL(route.request().url());
    return [new URL(API_BASE).origin,new URL(baseURL).origin].includes(u.origin)?route.continue():route.abort();
  });
}

for(const run of cases){
  test(`wordmark disclosure, scroll contrast and role-safe navigation: ${run.role} ${run.width}`,async({browser,request,baseURL},info)=>{
    test.setTimeout(90000);
    const context=await browser.newContext({baseURL,viewport:{width:run.width,height:run.height},reducedMotion:run.motion,serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try{
      const page=await context.newPage();
      await guard(page,baseURL!);
      await context.addInitScript(edition=>localStorage.setItem("booker.edition",edition),run.edition);
      let org:string|undefined;
      if(run.role!=="guest"){
        const auth=await login(request,DEMO_ACCOUNTS[run.role]),me=await fetchMe(request,auth.token);
        org=me.organizations.find(o=>o.kind===run.role)!.id;
        await injectSession(page,auth.token,org);
      }
      await page.goto("/legal/offer");
      await expect(page.locator("#content h1")).toBeVisible();
      if(run.role!=="guest")await expect(page.getByRole("button",{name:/Уведомления/})).toBeVisible();
      await page.evaluate(()=>document.fonts.ready);
      await page.screenshot({path:info.outputPath("before-scroll.png")});
      const menu=page.locator("header.top details[data-brand-menu]");
      if(!await menu.count()){
        await page.evaluate(()=>window.scrollTo({top:260,behavior:"instant"}));
        await page.screenshot({path:info.outputPath("baseline-scrolled.png")});
        await page.evaluate(()=>window.scrollTo({top:0,behavior:"instant"}));
      }
      const trigger=menu.locator("summary");
      const panel=menu.getByRole("navigation",{name:"Быстрая навигация"});
      await expect(menu).toBeVisible();
      await expect(trigger).toHaveAccessibleName("Букер — меню");
      await expect(trigger).toHaveAttribute("aria-expanded","false");
      await expect(panel).not.toBeVisible();
      const initial=await trigger.locator(".brand-word").evaluate(el=>Number(getComputedStyle(el).opacity));
      await page.evaluate(()=>window.scrollTo({top:260,behavior:"instant"}));
      await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(50);
      await expect(menu).toHaveAttribute("data-scrolled","");
      await expect.poll(()=>trigger.locator(".brand-word").evaluate(el=>Number(getComputedStyle(el).opacity))).toBeLessThan(initial);
      await page.waitForTimeout(250);
      const geometry=await trigger.evaluate(el=>{
        const b=el.getBoundingClientRect(),word=el.querySelector(".brand-word")!;
        const c=getComputedStyle(el),w=getComputedStyle(word);
        const channels=(s:string)=>s.match(/[\d.]+/g)!.map(Number);
        const [r,g,blue,a=1]=channels(c.backgroundColor);
        const [wr,wg,wb]=channels(w.color);
        const op=Number(w.opacity);
        const luminance=(rgb:number[])=>rgb.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
        const worst=[0,255].map(back=>{
          const bg=[r,g,blue].map(v=>v*a+back*(1-a));
          const ink=[wr,wg,wb].map((v,i)=>v*op+bg[i]*(1-op));
          const vals=[luminance(ink),luminance(bg)].sort((a,b)=>b-a);
          return (vals[0]+.05)/(vals[1]+.05);
        });
        return {height:b.height,width:b.width,left:b.left,opacity:op,contrast:Math.min(...worst),scrollWidth:document.documentElement.scrollWidth,headerPosition:getComputedStyle(el.closest("header")!).position,headerBackground:getComputedStyle(el.closest("header")!).backgroundColor};
      });
      console.log(JSON.stringify({run,geometry}));
      expect(geometry.height).toBeGreaterThanOrEqual(44);
      expect(geometry.width).toBeGreaterThanOrEqual(44);
      expect(geometry.contrast).toBeGreaterThanOrEqual(4.5);
      expect(geometry.headerPosition).toBe("sticky");
      expect(geometry.headerBackground).toBe("rgba(0, 0, 0, 0)");
      expect(geometry.scrollWidth).toBe(run.width);
      await page.screenshot({path:info.outputPath("scrolled-logo.png")});
      // Real pointer click at the visible sticky wordmark, without locator auto-scroll.
      const scrollBeforeOpen=await page.evaluate(()=>scrollY);
      const rect=await trigger.boundingBox();
      expect(rect).not.toBeNull();
      await page.mouse.click(rect!.x+rect!.width/2,rect!.y+rect!.height/2);
      await expect(trigger).toHaveAttribute("aria-expanded","true");
      await expect(panel).toBeVisible();
      const scrollAfterOpen=await page.evaluate(()=>scrollY);
      console.log(JSON.stringify({role:run.role,scrollBeforeOpen,scrollAfterOpen}));
      expect(Math.abs(scrollAfterOpen-scrollBeforeOpen)).toBeLessThanOrEqual(2);
      const animation=await panel.evaluate(el=>({name:getComputedStyle(el).animationName,duration:getComputedStyle(el).animationDuration}));
      if(run.motion==="reduce")expect(animation.name).toBe("none");
      else expect(animation.name).not.toBe("none");
      await page.waitForTimeout(250);
      const links=await panel.getByRole("link").evaluateAll(els=>els.map(el=>{
        const r=el.getBoundingClientRect();return {href:el.getAttribute("href"),name:el.textContent?.trim(),height:r.height,width:r.width,left:r.left,right:r.right};
      }));
      console.log(JSON.stringify({role:run.role,links,animation}));
      expect(links.every(l=>l.height>=44&&l.width>=44&&l.left>=0&&l.right<=run.width+1)).toBe(true);
      const panelContrast=await panel.evaluate(el=>{
        const rgb=(s:string)=>s.match(/[\d.]+/g)!.slice(0,3).map(Number);
        const lum=(s:string)=>rgb(s).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
        return Math.min(...[...el.querySelectorAll("a")].map(a=>{
          const colors=[lum(getComputedStyle(a).color),lum(getComputedStyle(el).backgroundColor)].sort((a,b)=>b-a);
          return (colors[0]+.05)/(colors[1]+.05);
        }));
      });
      expect(panelContrast).toBeGreaterThanOrEqual(4.5);
      expect(new Set(links.map(l=>l.href)).size).toBe(links.length);
      await expect(panel.getByRole("link",{name:"Главная",exact:true})).toHaveAttribute("href","/");
      if(run.role==="guest"){
        await expect(panel.getByRole("link",{name:"Найти артиста",exact:true})).toHaveAttribute("href","/search?kind=artist");
        await expect(panel.getByRole("link",{name:"Войти",exact:true})).toHaveAttribute("href","/login?next=%2Flegal%2Foffer");
        await expect(panel.getByRole("link",{name:"Заявки",exact:true})).toHaveCount(0);
      }else {
        const role=run.role==="artist"?"performer":run.role;
        await expect(panel.getByRole("link",{name:"Кабинет",exact:true})).toHaveAttribute("href",`/cabinet/${role}`);
        await expect(panel.getByRole("link",{name:"Сообщения",exact:true})).toHaveAttribute("href",`/cabinet/${role}/messages`);
        if(run.role==="customer")await expect(panel.getByRole("link",{name:"Создать заявку",exact:true})).toHaveAttribute("href","/events/new");
        else {
          await expect(panel.getByRole("link",{name:"Календарь",exact:true})).toHaveAttribute("href",`/cabinet/${role}/calendar`);
          await expect(panel.getByRole("link",{name:"Заявки",exact:true})).toHaveAttribute("href",`/cabinet/${role}/requests`);
          await expect(panel.getByRole("link",{name:"Создать заявку",exact:true})).toHaveCount(0);
        }
      }
      await page.screenshot({path:info.outputPath("open-menu.png")});
      const home=panel.getByRole("link",{name:"Главная",exact:true});
      await home.focus();await page.keyboard.press("Escape");
      await expect(panel).not.toBeVisible();await expect(trigger).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(panel).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(home).toBeFocused();
      const nav=page.locator("header.top .nav-mobile-auth:visible, header.top .nav-public:visible").first();
      const outside=run.role==="guest"?page.locator("#content h1"):nav.getByRole("button",{name:/Уведомления/});
      if(run.role!=="guest"){
        await outside.click();
        const notifications=page.getByRole("region",{name:"Уведомления"});
        await expect(notifications).toBeVisible();
        await expect(panel).not.toBeVisible();
        await trigger.click();
        await expect(notifications).not.toBeVisible();
        await expect(panel).toBeVisible();
      }else {
        // A verified outside DOM point, not the scrollbar or an interactive link.
        expect(await page.evaluate(()=>{const el=document.elementFromPoint(8,32);return Boolean(el&&!el.closest("details[data-brand-menu],a,button,summary"));})).toBe(true);
        await page.mouse.click(8,32);
        await expect(panel).not.toBeVisible();
        await trigger.click();
      }
      await home.click();await expect(page).toHaveURL(/\/$/);
      await expect(panel).not.toBeVisible();
    }finally{await context.close();}
  });
}

test("native wordmark disclosure keeps home reachable without JavaScript",async({browser,baseURL})=>{
  test.setTimeout(90_000);
  const context=await browser.newContext({baseURL,javaScriptEnabled:false,viewport:{width:390,height:844},serviceWorkers:"block",
    proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
  try{
    const page=await context.newPage();await guard(page,baseURL!);
    await page.goto("/legal/offer");
    const menu=page.locator("header.top details[data-brand-menu]");
    await expect(menu).toBeVisible();
    await menu.locator("summary").click();
    const home=menu.getByRole("link",{name:"Главная",exact:true});
    await expect(home).toBeVisible();await expect(home).toHaveAttribute("href","/");
    await home.click();await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading",{name:"Букер",exact:true})).toBeVisible();
  }finally{await context.close();}
});

test("approved home and default M04 keep bespoke chrome",async({page,baseURL})=>{
  await guard(page,baseURL!);
  await page.goto("/");
  await expect(page.locator(".bk-live-home")).toBeVisible();
  await expect(page.locator("header.top details[data-brand-menu]")).not.toBeVisible();
  await page.goto("/events/new");
  await expect(page.locator("#m4")).toBeVisible({timeout:20000});
  await expect(page.locator("header.top details[data-brand-menu]")).toHaveCount(0);
});
