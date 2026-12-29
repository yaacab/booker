import { expect,test } from "@playwright/test";
import { API_BASE,DEMO_ACCOUNTS,fetchMe,injectSession,login,postJson,register } from "./helpers";

test("calendar title and manage controls remain unobscured on both supplier routes",async({browser,request,baseURL},info)=>{
  test.setTimeout(180_000);
  expect(process.env.BOOKER_RUNTIME_ENV).toBe("test");
  expect(process.env.BOOKER_DATABASE_URL).toMatch(/^sqlite:\/\/\/\/tmp\//);
  expect(process.env.BOOKER_PAYMENT_PROVIDER).toBe("stub");
  expect(process.env.BOOKER_EMAIL_PROVIDER).toBe("disabled");
  const api=new URL(API_BASE), web=new URL(baseURL!);
  expect(api.hostname).toBe("127.0.0.1");expect(web.hostname).toBe("127.0.0.1");
  const viewer=await register(request,"calendar-header-viewer-"+Date.now()+"@booker.test","E2E Наблюдатель");
  for(const kind of ["artist","venue"] as const){
    const owner=await login(request,kind==="artist"?DEMO_ACCOUNTS.artist:DEMO_ACCOUNTS.venue);
    const org=(await fetchMe(request,owner.token)).organizations.find(o=>o.kind===kind)!;
    await postJson(request,"/orgs/"+org.id+"/members",owner.token,{user_id:viewer.user_id,role:"viewer"},org.id);
    for(const viewport of [{width:390,height:844},{width:1440,height:900}]){
      for(const account of [{name:"owner",token:owner.token},{name:"viewer",token:viewer.token}]){
        const context=await browser.newContext({baseURL,viewport,reducedMotion:"reduce",serviceWorkers:"block",proxy:{server:"http://127.0.0.1:9",bypass:"127.0.0.1"}});
        try{
          const page=await context.newPage();let writes=0;
          await page.route("**/*",route=>{
            const req=route.request(),url=new URL(req.url());
            if(![api.origin,web.origin].includes(url.origin)&&url.protocol!=="data:")return route.abort();
            if(!["GET","OPTIONS","HEAD"].includes(req.method())){
              if(url.pathname!=="/analytics/events")writes++;
              return route.abort();
            }
            return route.continue();
          });
          await injectSession(page,account.token,org.id);
          await page.goto("/cabinet/"+(kind==="artist"?"performer":"venue")+"/calendar");
          const panel=kind==="artist"?page.getByTestId("performer-calendar-overview"):page.getByRole("region",{name:"Календарь залов",exact:true});
          await expect(panel).toBeVisible();
          const title=page.locator("#cabinet-heading");
          await expect(title).toBeVisible();
          const manage=page.locator(".cabinet-hero-actions a[href='#calendar-manage']");
          await expect(manage).toBeVisible();
          // Reproduce the owner review scrolled card: real primary action text
          // must remain readable/clickable when it enters the header band.
          await manage.evaluate(el=>window.scrollTo({top:scrollY+el.getBoundingClientRect().top-16,behavior:"instant"}));
          const cta=await manage.evaluate(el=>{
            const box=el.getBoundingClientRect(),header=document.querySelector("header.top")!;
            const range=document.createRange(); range.selectNodeContents(el);
            const r=Array.from(range.getClientRects()).find(v=>v.width>1&&v.height>1)!;
            const x=r.left+Math.min(8,r.width/2), y=r.top+r.height/2;
            const hit=document.elementFromPoint(x,y);
            return {top:box.top,y,headerBottom:header.getBoundingClientRect().bottom,hit:hit?.className,ctaHit:hit===el||el.contains(hit),headerHit:header.contains(hit),scrollY};
          });
          console.log(JSON.stringify({kind,account:account.name,viewport,cta}));
          expect.soft(cta.ctaHit).toBe(true);
          expect.soft(cta.headerHit).toBe(false);
          await page.screenshot({path:info.outputPath(kind+"-"+account.name+"-"+viewport.width+"-cta.png")});
          // Real same-page action navigates to the management disclosure.
          await manage.focus();await page.keyboard.press("Enter");
          const disclosure=page.locator("details#calendar-manage");
          await expect(disclosure).toHaveAttribute("open","");
          const summary=disclosure.locator("summary");
          await summary.focus();
          // Tab focus / scrolling must not leave the primary control behind chrome.
          const measure=async()=>summary.evaluate(el=>{
            const rect=el.getBoundingClientRect(),header=document.querySelector("header.top")!;
            const x=rect.left+Math.min(50,rect.width/2),y=rect.top+rect.height/2;
            const hit=document.elementFromPoint(x,y);
            return {top:rect.top,y,headerBottom:header.getBoundingClientRect().bottom,hit:hit?.className,summaryHit:hit===el||el.contains(hit),headerHit:header.contains(hit),scrollY,scrollWidth:document.documentElement.scrollWidth};
          });
          await page.waitForTimeout(220);
          const natural=await measure();
          // Scroll a focused control to the top of the reading area, like a user
          // reviewing the section after navigating or keyboard traversal.
          await summary.evaluate(el=>window.scrollTo({top:scrollY+el.getBoundingClientRect().top-12,behavior:"instant"}));
          const scrolled=await measure();
          console.log(JSON.stringify({kind,account:account.name,viewport,natural,scrolled}));
          await page.screenshot({path:info.outputPath(kind+"-"+account.name+"-"+viewport.width+".png")});
          expect.soft(scrolled.scrollWidth).toBe(viewport.width);
          expect.soft(scrolled.summaryHit).toBe(true);
          expect.soft(scrolled.headerHit).toBe(false);
          await expect(summary).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(disclosure).not.toHaveAttribute("open","");
          await page.keyboard.press("Enter");
          await expect(disclosure).toHaveAttribute("open","");
          if(account.name==="viewer"){
            await expect(disclosure.getByText("Только просмотр: слоты открывает менеджер.",{exact:true})).toBeVisible();
            await expect(disclosure.locator("form")).toHaveCount(0);
          }
          expect(writes).toBe(0);
        }finally{await context.close();}
      }
    }
  }
});
