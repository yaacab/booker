import {expect, test} from "@playwright/test";
import {API_BASE, register, postJson, injectSession} from "./helpers";

for (const width of [390,1440,320,720]) {
  test(`M04 puzzle choices ${width}`, async ({browser,request,baseURL}, info) => {
    expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
    expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
    expect([new URL(API_BASE).hostname,new URL(baseURL!).hostname]).toEqual(["127.0.0.1","127.0.0.1"]);
    const user = await register(request,`pieces-${Date.now()}@booker.test`,"Puzzle test");
    const org = await postJson<{id:string}>(request,"/orgs",user.token,{name:"Puzzle test",kind:"customer"});
    const context = await browser.newContext({baseURL, viewport:{width,height:width===320?720:width===390?844:960},
      hasTouch:true, reducedMotion:width===390?"no-preference":"reduce", serviceWorkers:"block",
      proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
    try {
      await context.route(/^https?:/, route=>{
        const url=new URL(route.request().url());
        if ([new URL(API_BASE).origin,new URL(baseURL!).origin].includes(url.origin)) return route.continue();
        if(url.hostname==="images.unsplash.com" && route.request().resourceType()==="image"){
          const photo=url.pathname.includes("151916")?"venue":url.pathname.includes("149268")?"photographer":"dj";
          return route.fulfill({path:`public/design/puzzle-${photo}.png`});
        }
        return route.abort();
      });
      const page=await context.newPage();
      await injectSession(page,user.token,org.id);
      await page.goto("/events/new#eventFormat");
      const rail=page.locator("#m4 .m4-car");
      const main=rail.locator(".is-center");
      await expect(main).toContainText("Частная вечеринка",{timeout:15000});
      await rail.focus();
      await page.waitForTimeout(500);
      const label=main.locator(".m4-card-t");
      await expect(label).toHaveText("Частная вечеринка");
      expect(await label.evaluate(el=>{
        const text=document.createRange();
        text.selectNodeContents(el);
        return Array.from(text.getClientRects()).every(r=>[r.left+1,r.right-1].every(x=>
          el.contains(document.elementFromPoint(x,r.top+r.height/2))));
      })).toBe(true);
      await page.keyboard.press("ArrowRight");
      await expect(main).toContainText("Свадьба");
      await page.waitForTimeout(600);
      await rail.evaluate(el=>el.blur());
      await page.screenshot({path:info.outputPath(width+"-choices.png")});
      await expect(main).toHaveCSS("clip-path",/url|path/);
      const geometry=await main.evaluate(el=>{
        const box=el.getBoundingClientRect();
        const hit=(x:number,y:number)=>el.contains(document.elementFromPoint(box.x+x*box.width,box.y+y*box.height));
        const peers=Array.from(el.parentElement!.querySelectorAll(".m4-card:not(.is-center)")).filter(p=>{
          const rect=p.getBoundingClientRect();
          return rect.width < box.width && Math.min(innerWidth,rect.right)-Math.max(0,rect.left)>=44;
        });
        return {tab:hit(.49,.07),cut:!hit(.05,.38),body:hit(.5,.75),peers:peers.length,
          width:document.documentElement.scrollWidth,heights:Array.from(document.querySelectorAll(".m4-arrow"),b=>b.getBoundingClientRect().height)};
      });
      expect(geometry).toMatchObject({tab:true,cut:true,body:true,width});
      expect(geometry.peers).toBeGreaterThanOrEqual(2);
      expect(Math.min(...geometry.heights)).toBeGreaterThanOrEqual(44);
      const touch=await context.newCDPSession(page);
      const box=(await main.boundingBox())!;
      const y=box.y+box.height*.65;
      await touch.send("Input.dispatchTouchEvent",{type:"touchStart",touchPoints:[{x:width/2+40,y}]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchMove",touchPoints:[{x:width/2-40,y}]});
      await touch.send("Input.dispatchTouchEvent",{type:"touchEnd",touchPoints:[]});
      await expect(main).toContainText("Корпоратив");
      await rail.focus();
      await page.keyboard.press("ArrowLeft");
      await expect(main).toContainText("Свадьба");
      await expect(rail).toBeFocused();
      await page.waitForTimeout(500);
      await page.evaluate(()=>{
        const original=Element.prototype.animate;
        Element.prototype.animate=function(...args){
          if(this.matches(".m4-pc.is-lift")) document.documentElement.dataset.flight="true";
          return original.apply(this,args);
        };
      });
      if(width===390) {
        await rail.evaluate(el=>el.blur());
        await main.tap();
      }
      else await page.keyboard.press("Enter");
      await expect(page.locator(".m4-core-t")).toHaveText("Свадьба");
      await expect(rail).toHaveAttribute("aria-label","Дата и город");
      expect(await page.evaluate(()=>document.documentElement.dataset.flight==="true")).toBe(width===390);
      await page.locator(".m4-param").filter({hasText:"Формат"}).click();
      await expect(main).toHaveAttribute("aria-selected","true");
      await expect(main).toContainText("Свадьба");
    } finally {await context.close();}
  });
}
